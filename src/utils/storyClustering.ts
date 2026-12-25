/**
 * Intelligent Story Clustering Utility
 * Groups similar news articles from different sources about the same event
 * using Bengali/English normalization, inflection stemming, IDF-weighted
 * title & lead-content similarity, character n-grams, and time-window guards.
 */

import { compareByPubDateDesc, getValidTimestamp } from './dateUtils';
import {
    computeBuiltinSemanticVector,
    cosineSimilarity,
    getCachedArticleVector,
    normalizeL2,
} from '../services/localAi/embeddingEngine';
import type { NewsArticle } from '../types';

export interface ArticleSimilarityOptions {
    maxTimeDiffMs?: number;
}

export interface ClusterArticlesOptions {
    threshold?: number;
    maxTimeDiffMs?: number;
    requireDifferentSources?: boolean;
    /** Optional preloaded embeddings (e.g. Ollama bge-m3 or ONNX e5-small) keyed by article id. */
    externalVectors?: Map<string, Float32Array>;
}

export interface ArticleCluster<T extends Partial<NewsArticle> = NewsArticle> {
    id: string;
    primary: T;
    related: T[];
    count: number;
    sources: string[];
    isCluster: boolean;
}

export interface FindNewlyArrivedRelatedOptions<T extends Partial<NewsArticle> = NewsArticle>
    extends ClusterArticlesOptions {
    prevArticles?: T[] | null;
}

interface WeightedVector {
    weights: Map<string, number>;
    norm: number;
    totalWeight: number;
}

interface SimilarityFeatures {
    titleVec: WeightedVector;
    bodyVec: WeightedVector;
    semanticVec: Float32Array;
    hasBangla: boolean;
    titleNgrams: Set<string>;
    hasLead: boolean;
    category: string | null;
    timestamp: number | null;
}

interface ArticleFeature<T extends Partial<NewsArticle>> extends SimilarityFeatures {
    article: T;
    sourceKeys: string[];
    titleTokens: string[];
    bodyTokens: string[];
}

interface InternalCluster<T extends Partial<NewsArticle>> {
    members: ArticleFeature<T>[];
    sourceKeys: Set<string>;
    centroid: SimilarityFeatures;
}

export const DEFAULT_CLUSTER_THRESHOLD = 0.3;
export const DEFAULT_MAX_TIME_DIFF_MS = 72 * 60 * 60 * 1000; // 72 hours
const FULL_SCORE_WINDOW_MS = 36 * 60 * 60 * 1000; // 36 hours
const MAX_LEAD_CHARS = 350;

// Common Bengali & English stopwords that dilute headline/lead similarity
const CLUSTER_STOP_WORDS = new Set([
    // Bengali function words & generic news filler
    'ও', 'এবং', 'কিন্তু', 'অথবা', 'তবে', 'তাই', 'যদি', 'যদিও', 'কারণ', 'কারনে',
    'জন্য', 'জন্যে', 'দ্বারা', 'থেকে', 'চেয়ে', 'চেয়ে', 'পর', 'পরে', 'আগে', 'উপর',
    'উপরে', 'নিচে', 'মধ্যে', 'ভেতরে', 'কাছে', 'দিকে', 'পাশে', 'সাথে', 'সঙ্গে',
    'নিয়ে', 'নিয়ে', 'দিয়ে', 'দিয়ে', 'হয়ে', 'হয়ে', 'করে', 'করেছে', 'করেছেন',
    'করেন', 'করছে', 'করছেন', 'করল', 'করলেন', 'করতে', 'করা', 'হলো', 'হল', 'হয়',
    'হয়েছে', 'হয়েছে', 'হচ্ছে', 'হবে', 'হতে', 'আছে', 'নেই', 'ছিল', 'ছিলেন',
    'থাকবে', 'থাকে', 'থাকেন', 'নয়', 'নয়', 'না', 'নি', 'এই', 'ওই', 'সেই', 'সব',
    'সকল', 'কিছু', 'অনেক', 'আরও', 'আরো', 'এক', 'একটি', 'একজন', 'কোনো', 'কোন',
    'কি', 'কী', 'কেন', 'কিভাবে', 'কীভাবে', 'কবে', 'কোথায়', 'কোথায়', 'কে', 'কার',
    'কাকে', 'যে', 'যা', 'যিনি', 'যারা', 'যার', 'তার', 'তাঁর', 'তাদের', 'আমার',
    'আমাদের', 'তারা', 'তিনি', 'সে', 'এটা', 'এটি', 'এতে', 'বলা', 'বলে', 'বলেন',
    'বলেছেন', 'বললেন', 'জানান', 'জানিয়েছেন', 'জানিয়েছেন', 'জানালেন', 'গেছে',
    'গেল', 'যাবে', 'যায়', 'যায়', 'আসা', 'আসে', 'আসেন', 'দেওয়া', 'দেওয়া', 'দেয়',
    'দেয়', 'দিতে', 'নেওয়া', 'নেওয়া', 'নেয়', 'নেয়', 'নিতে', 'আজ', 'কাল',
    'গতকাল', 'আগামীকাল', 'এখন', 'তখন', 'যখন', 'রয়েছে', 'রয়েছে', 'রইল', 'বিষয়',
    'বিষয়', 'মত', 'মতো', 'ভিডিও', 'ছবি', 'লাইভ', 'খবর', 'সংবাদ', 'আপডেট',
    'বিস্তারিত', 'সর্বশেষ', 'ব্রেকিং', 'প্রতিবেদন', 'জানানো', 'পড়েছে', 'পড়েছে',
    'পড়ে', 'পড়ে', 'শুরু', 'শেষ', 'হওয়ায়', 'হওয়ায়', 'থাকায়', 'থাকায়',
    // English stopwords
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
    'has', 'have', 'had', 'not', 'but', 'you', 'your', 'will', 'can', 'into',
    'over', 'after', 'before', 'about', 'amid', 'says', 'said', 'new', 'news',
    'live', 'update', 'updates', 'video', 'report', 'breaking'
]);

// Common Bengali orthographic/spelling aliases (normalized form -> canonical)
const TOKEN_ALIASES = new Map([
    ['গ্রেফতার', 'গ্রেপ্তার'],
    ['ইসরাইল', 'ইসরায়েল'],
    ['ইজরায়েল', 'ইসরায়েল'],
    ['ইজরাইল', 'ইসরায়েল'],
    ['আমেরিকা', 'যুক্তরাষ্ট্র'],
    ['মার্কিন', 'যুক্তরাষ্ট্র'],
    ['অগ্নিকান্ড', 'আগুন'],
    ['অগ্নিকাণ্ড', 'আগুন'],
    ['অগ্নিকান্দ', 'আগুন'],
    ['মৃত্যু', 'নিহত'],
    ['মারা', 'নিহত'],
    ['স্থগিত', 'বন্ধ'],
]);

// Bengali inflectional suffixes sorted longest-first for light stemming
const BENGALI_SUFFIXES = [
    'গুলোর', 'গুলোকে', 'গুলিতে', 'গুলোতে', 'দেরকে', 'টিকে', 'টিতে', 'টাকে', 'টাতে',
    'গুলো', 'গুলি', 'খানা', 'খানি', 'দের', 'টার', 'টির', 'য়ের', 'এর', 'ের',
    'কে', 'তে', 'য়ে', 'রে', 'রা', 'টা', 'টি', 'য়', 'র', 'ে', 'ি'
];

const BENGALI_DIGITS: Record<string, string> = {
    '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
    '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9'
};

/**
 * Normalizes Bengali & English text for comparison without mutating display text.
 */
export function normalizeForClustering(text: unknown): string {
    if (!text || typeof text !== 'string') return '';

    return text
        .normalize('NFC')
        // Strip HTML tags if present
        .replace(/<[^>]+>/g, ' ')
        // Remove zero-width joiners/non-joiners/BOM
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        // Normalize Bengali nukta sequences (just in case)
        .replace(/য\u09BC/g, 'য়')
        .replace(/ড\u09BC/g, 'ড়')
        .replace(/ঢ\u09BC/g, 'ঢ়')
        // Normalize Bengali digits to ASCII digits so ৭ and 7 match
        .replace(/[০-৯]/g, (d) => BENGALI_DIGITS[d] || d)
        // Normalize common Bengali vowel/consonant orthographic variants
        .replace(/ী/g, 'ি')
        .replace(/ূ/g, 'ু')
        .replace(/ঈ/g, 'ই')
        .replace(/ঊ/g, 'উ')
        .replace(/ণ/g, 'ন')
        .replace(/ৎ/g, 'ত')
        // Replace punctuation & symbols with spaces
        .replace(/[।,.;:!?'"‘’“”()[\]{}<>|/\\\-—–_~`@#$%^&*+=·…]+/g, ' ')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

const isBengaliWord = (word: string): boolean => /[\u0980-\u09FF]/.test(word);

/**
 * Light morphological stemmer for Bengali case markers and simple English inflections.
 */
export function stemToken(rawToken: string): string {
    if (!rawToken) return '';
    let token = rawToken;

    const directAlias = TOKEN_ALIASES.get(token);
    if (directAlias !== undefined) {
        return directAlias;
    }

    if (isBengaliWord(token)) {
        // Strip up to two inflectional layers while preserving a meaningful stem (>= 3 chars)
        for (let pass = 0; pass < 2; pass++) {
            let stripped = false;
            for (const suffix of BENGALI_SUFFIXES) {
                if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
                    token = token.slice(0, -suffix.length);
                    stripped = true;
                    break;
                }
            }
            if (!stripped) break;
        }
    } else if (/^[a-z]+$/.test(token) && token.length >= 4) {
        if (token.endsWith('ing') && token.length >= 6) {
            token = token.slice(0, -3);
        } else if (token.endsWith('ed') && token.length >= 5) {
            token = token.slice(0, -2);
        } else if (token.endsWith('es') && token.length >= 5) {
            token = token.slice(0, -2);
        } else if (token.endsWith('s') && !token.endsWith('ss') && token.length >= 4) {
            token = token.slice(0, -1);
        }
    }

    return TOKEN_ALIASES.get(token) || token;
}

// Pre-normalized stopword set for fast lookup
const NORMALIZED_STOP_WORDS = new Set(
    Array.from(CLUSTER_STOP_WORDS).map((w) => normalizeForClustering(w))
);

/**
 * Extracts meaningful stemmed tokens from text.
 */
function tokenize(text: unknown): string[] {
    const normalized = normalizeForClustering(text);
    if (!normalized) return [];

    const rawWords = normalized.split(' ');
    const tokens: string[] = [];

    for (const raw of rawWords) {
        if (!raw) continue;
        // Keep numbers (even 1-2 digits like 7 or 15) as strong event anchors,
        // but skip 1-char non-numeric noise
        const isNumeric = /^\d+$/.test(raw);
        if (!isNumeric && raw.length < 2) continue;
        if (NORMALIZED_STOP_WORDS.has(raw)) continue;

        const stemmed = stemToken(raw);
        if (!stemmed) continue;
        if (!isNumeric && stemmed.length < 2) continue;
        if (NORMALIZED_STOP_WORDS.has(stemmed)) continue;

        tokens.push(stemmed);
    }

    return tokens;
}

/**
 * Builds character n-gram set from meaningful title tokens for fuzzy spelling matching.
 */
function buildCharNgrams(tokens: string[], n: number = 4): Set<string> {
    const ngrams = new Set<string>();
    for (const tok of tokens) {
        if (/^\d+$/.test(tok)) {
            ngrams.add(`#${tok}#`);
            continue;
        }
        if (tok.length <= n) {
            if (tok.length >= 2) ngrams.add(tok);
            continue;
        }
        for (let i = 0; i <= tok.length - n; i++) {
            ngrams.add(tok.slice(i, i + n));
        }
    }
    return ngrams;
}

function getDiceSimilarity(setA: Set<string>, setB: Set<string>): number {
    if (setA.size === 0 || setB.size === 0) return 0;
    const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
    let intersection = 0;
    for (const item of smaller) {
        if (larger.has(item)) intersection++;
    }
    return (2 * intersection) / (setA.size + setB.size);
}

function buildWeightedVector(tokens: string[], idfMap: Map<string, number>): WeightedVector {
    const tf = new Map<string, number>();
    for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) || 0) + 1);
    }
    const weights = new Map<string, number>();
    let normSq = 0;
    let totalWeight = 0;
    for (const [tok, count] of tf.entries()) {
        const idf = idfMap.get(tok) ?? 1;
        const w = (1 + Math.log(count)) * idf;
        weights.set(tok, w);
        normSq += w * w;
        totalWeight += w;
    }
    return {
        weights,
        norm: Math.sqrt(normSq),
        totalWeight
    };
}

function computeVectorMetrics(
    vecA: WeightedVector | null | undefined,
    vecB: WeightedVector | null | undefined
): { cosine: number; overlap: number; sharedCount: number } {
    if (!vecA || !vecB || vecA.norm === 0 || vecB.norm === 0) {
        return { cosine: 0, overlap: 0, sharedCount: 0 };
    }

    const [smaller, larger] = vecA.weights.size <= vecB.weights.size ? [vecA, vecB] : [vecB, vecA];
    let dot = 0;
    let sharedMinWeight = 0;
    let sharedCount = 0;

    for (const [tok, wA] of smaller.weights.entries()) {
        const wB = larger.weights.get(tok);
        if (wB !== undefined) {
            dot += wA * wB;
            sharedMinWeight += Math.min(wA, wB);
            sharedCount++;
        }
    }

    if (sharedCount === 0) {
        return { cosine: 0, overlap: 0, sharedCount: 0 };
    }

    const cosine = dot / (vecA.norm * vecB.norm);
    const minTotal = Math.min(vecA.totalWeight, vecB.totalWeight);
    const overlap = minTotal > 0 ? sharedMinWeight / minTotal : 0;

    return { cosine, overlap, sharedCount };
}

const NON_DISTINCT_HOSTS = new Set([
    'news.google.com',
    'feedproxy.google.com',
    'feeds.feedburner.com',
    'example.com',
    'example.org',
    'example.net',
    'localhost',
]);

function getCanonicalArticleLink(link: string | null | undefined): string {
    if (!link || typeof link !== 'string') return '';
    try {
        const parsed = new URL(link.trim());
        const host = parsed.hostname.toLowerCase().replace(/^(?:www\.|m\.|amp\.)/, '');
        const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
        if (!host || !path || path === '/') return '';
        return `${host}${path}`;
    } catch {
        return '';
    }
}

/**
 * Returns all canonical source identity keys for an article (normalized sourceId,
 * display source name, and publisher hostname) so duplicate outlet entries like
 * `kaler-kantho` vs `kalerkantho` are recognized as the same source.
 */
function getSourceIdentityKeys(article: Partial<NewsArticle> | null | undefined): string[] {
    const keys = new Set<string>();

    const rawId = String(article?.sourceId || '').trim().toLowerCase();
    if (rawId) {
        keys.add(`id:${rawId}`);
        const compactId = rawId.replace(/[^a-z0-9\u0980-\u09FF]+/g, '');
        if (compactId) keys.add(`id:${compactId}`);
    }

    const rawName = String(article?.source || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
    if (rawName) {
        keys.add(`name:${rawName}`);
    }

    if (article?.link && typeof article.link === 'string') {
        try {
            const host = new URL(article.link.trim()).hostname.toLowerCase().replace(/^(?:www\.|m\.|amp\.)/, '');
            if (host && !NON_DISTINCT_HOSTS.has(host)) {
                keys.add(`host:${host}`);
            }
        } catch {
            // ignore invalid link
        }
    }

    return Array.from(keys);
}

function getSpecificCategory(article: Partial<NewsArticle> | null | undefined): string | null {
    const cat = String(article?.category || '').trim().toLowerCase();
    if (!cat || cat === 'general' || cat === 'all' || cat === 'other') return null;
    return cat;
}

function getTimeDecayFactor(tsA: number | null, tsB: number | null, maxTimeDiffMs: number): number {
    if (tsA === null || tsB === null) return 1;
    const diff = Math.abs(tsA - tsB);
    if (diff > maxTimeDiffMs) return 0;
    if (diff <= FULL_SCORE_WINDOW_MS) return 1;
    const span = Math.max(1, maxTimeDiffMs - FULL_SCORE_WINDOW_MS);
    const ratio = (diff - FULL_SCORE_WINDOW_MS) / span;
    return 1 - ratio * 0.18;
}

/**
 * Computes intelligent similarity score (0..1) between two pre-featured articles.
 */
function computePairSimilarity(
    featA: SimilarityFeatures,
    featB: SimilarityFeatures,
    maxTimeDiffMs: number
): number {
    const timeFactor = getTimeDecayFactor(featA.timestamp, featB.timestamp, maxTimeDiffMs);
    if (timeFactor === 0) return 0;

    const titleMetrics = computeVectorMetrics(featA.titleVec, featB.titleVec);
    const charSim = getDiceSimilarity(featA.titleNgrams, featB.titleNgrams);

    // Overlap coefficient is only trusted when at least 2 meaningful title tokens match
    const effectiveTitleOverlap = titleMetrics.sharedCount >= 2 ? titleMetrics.overlap : 0;
    const titleScore =
        0.5 * titleMetrics.cosine +
        0.25 * effectiveTitleOverlap +
        0.25 * charSim;

    let combined = titleScore;
    let totalShared = titleMetrics.sharedCount;

    if (featA.hasLead && featB.hasLead) {
        const bodyMetrics = computeVectorMetrics(featA.bodyVec, featB.bodyVec);
        totalShared = Math.max(totalShared, bodyMetrics.sharedCount);

        combined = 0.68 * titleScore + 0.32 * bodyMetrics.cosine;

        // If two outlets wrote completely different headlines (e.g., quote vs fact)
        // but their lead paragraphs strongly describe the exact same event
        if (bodyMetrics.cosine >= 0.42 && bodyMetrics.sharedCount >= 4) {
            combined = Math.max(combined, 0.4 * titleScore + 0.6 * bodyMetrics.cosine);
        }
    }

    // Cross-lingual & paraphrase semantic vector similarity (Bangla <-> English concept bridge)
    const semanticSim = cosineSimilarity(featA.semanticVec, featB.semanticVec);
    const isCrossScriptPair = featA.hasBangla !== featB.hasBangla;

    // Require minimum concrete evidence so a single common word never clusters unrelated stories,
    // unless strong cross-lingual / paraphrase semantic alignment clearly connects the two articles
    const strongSemanticMatch = isCrossScriptPair ? semanticSim >= 0.46 : semanticSim >= 0.64;
    if (totalShared < 2 && charSim < 0.48 && !strongSemanticMatch) {
        return 0;
    }

    if (strongSemanticMatch) {
        combined = Math.max(combined, isCrossScriptPair ? semanticSim * 0.78 : semanticSim * 0.68);
    } else if (semanticSim >= 0.38 && combined >= 0.14) {
        combined = 0.78 * combined + 0.22 * semanticSim;
    }

    // Category coherence adjustment
    if (featA.category && featB.category) {
        if (featA.category === featB.category && combined >= 0.18) {
            combined += 0.04;
        } else if (featA.category !== featB.category) {
            combined -= 0.08;
        }
    }

    return Math.max(0, Math.min(1, combined * timeFactor));
}

/**
 * Builds a cluster centroid feature from all articles currently in a cluster.
 */
function buildClusterCentroid<T extends Partial<NewsArticle>>(
    members: ArticleFeature<T>[],
    idfMap: Map<string, number>
): SimilarityFeatures {
    const titleTokens: string[] = [];
    const bodyTokens: string[] = [];
    const titleNgrams = new Set<string>();
    let hasLead = false;

    const dims = members[0]?.semanticVec.length ?? 0;
    const centroidSemantic = new Float32Array(dims);

    for (const m of members) {
        titleTokens.push(...m.titleTokens);
        bodyTokens.push(...m.bodyTokens);
        for (const ng of m.titleNgrams) titleNgrams.add(ng);
        if (m.hasLead) hasLead = true;
        if (dims > 0 && m.semanticVec.length === dims) {
            for (let i = 0; i < dims; i++) {
                centroidSemantic[i] += m.semanticVec[i];
            }
        }
    }
    if (dims > 0) normalizeL2(centroidSemantic);

    return {
        titleVec: buildWeightedVector(titleTokens, idfMap),
        bodyVec: buildWeightedVector(bodyTokens, idfMap),
        semanticVec: centroidSemantic,
        hasBangla: members.some((m) => m.hasBangla),
        titleNgrams,
        hasLead,
        category: members[0].category,
        timestamp: members[0].timestamp,
    };
}

/**
 * Extracts article features + corpus IDF map for a batch of articles.
 */
function prepareFeatures<T extends Partial<NewsArticle>>(
    articles: T[],
    externalVectors?: Map<string, Float32Array>
): { features: ArticleFeature<T>[]; idfMap: Map<string, number> } {
    const rawFeatures = articles.map((article) => {
        const title = article?.title || '';
        const leadRaw = (article?.shortContent || article?.content || '').slice(0, MAX_LEAD_CHARS);
        const titleTokens = tokenize(title);
        const leadTokens = tokenize(leadRaw);
        const bodyTokens = leadTokens.length > 0 ? [...titleTokens, ...leadTokens] : titleTokens;
        const articleId = article?.id ? String(article.id) : '';
        const extVec =
            (articleId && externalVectors?.get(articleId)) ||
            (articleId ? getCachedArticleVector(articleId) : null);

        return {
            article,
            sourceKeys: getSourceIdentityKeys(article),
            category: getSpecificCategory(article),
            timestamp: getValidTimestamp(article),
            titleTokens,
            bodyTokens,
            semanticVec:
                extVec && extVec.length > 0
                    ? extVec
                    : computeBuiltinSemanticVector(`${title} ${title} ${leadRaw}`),
            hasBangla: /[\u0980-\u09FF]/.test(title),
            hasLead: leadTokens.length >= 3,
            titleNgrams: buildCharNgrams(titleTokens, 4),
        };
    });

    // Compute smooth corpus IDF over title + lead tokens
    const docFreq = new Map<string, number>();
    const totalDocs = rawFeatures.length;

    for (const feat of rawFeatures) {
        const uniqueInDoc = new Set(feat.bodyTokens);
        for (const tok of uniqueInDoc) {
            docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
        }
    }

    const idfMap = new Map<string, number>();
    for (const [tok, df] of docFreq.entries()) {
        idfMap.set(tok, Math.log((totalDocs + 1) / (df + 1)) + 1);
    }

    const features: ArticleFeature<T>[] = rawFeatures.map((feat) => ({
        ...feat,
        titleVec: buildWeightedVector(feat.titleTokens, idfMap),
        bodyVec: buildWeightedVector(feat.bodyTokens, idfMap),
    }));

    return { features, idfMap };
}

/**
 * Public helper to compute similarity (0-1) between two articles.
 */
export function getArticleSimilarity(
    articleA: Partial<NewsArticle>,
    articleB: Partial<NewsArticle>,
    options: ArticleSimilarityOptions = {}
): number {
    const maxTimeDiffMs = options.maxTimeDiffMs ?? DEFAULT_MAX_TIME_DIFF_MS;
    const { features } = prepareFeatures([articleA, articleB]);
    return computePairSimilarity(features[0], features[1], maxTimeDiffMs);
}

/**
 * Cluster similar articles from different sources into single story cards.
 */
export function clusterArticles<T extends Partial<NewsArticle>>(
    articles: T[] | null | undefined,
    thresholdOrOptions: number | ClusterArticlesOptions = DEFAULT_CLUSTER_THRESHOLD
): ArticleCluster<T>[] {
    if (!Array.isArray(articles) || articles.length === 0) return [];

    const options: ClusterArticlesOptions =
        typeof thresholdOrOptions === 'object' && thresholdOrOptions !== null
            ? thresholdOrOptions
            : { threshold: thresholdOrOptions };

    const threshold = typeof options.threshold === 'number' ? options.threshold : DEFAULT_CLUSTER_THRESHOLD;
    const maxTimeDiffMs = options.maxTimeDiffMs ?? DEFAULT_MAX_TIME_DIFF_MS;
    const requireDifferentSources = options.requireDifferentSources ?? true;

    // Sort by date descending to prioritize newest as primary (unknown dates last)
    // and drop exact duplicate canonical article URLs before clustering
    const sortedRaw = [...articles].sort(compareByPubDateDesc);
    const seenCanonicalLinks = new Set<string>();
    const sorted: T[] = [];
    for (const item of sortedRaw) {
        const canonicalLink = getCanonicalArticleLink(item?.link);
        if (canonicalLink) {
            if (seenCanonicalLinks.has(canonicalLink)) continue;
            seenCanonicalLinks.add(canonicalLink);
        }
        sorted.push(item);
    }

    const { features, idfMap } = prepareFeatures(sorted, options.externalVectors);

    // Each cluster tracks its member features, seen source keys, and aggregate centroid
    const clusters: InternalCluster<T>[] = [];

    for (const candidate of features) {
        let bestCluster: InternalCluster<T> | null = null;
        let bestScore = -1;

        for (const cluster of clusters) {
            // Keep each cluster focused on distinct sources so same-source stories aren't falsely merged
            if (
                requireDifferentSources &&
                candidate.sourceKeys.length > 0 &&
                candidate.sourceKeys.some((key) => cluster.sourceKeys.has(key))
            ) {
                continue;
            }

            const primarySim = computePairSimilarity(candidate, cluster.members[0], maxTimeDiffMs);

            let effectiveScore = primarySim;
            if (cluster.members.length > 1) {
                // Guard against transitive topic drift by requiring a minimum floor match with the primary article
                if (primarySim >= threshold * 0.6) {
                    const centroidSim = computePairSimilarity(candidate, cluster.centroid, maxTimeDiffMs);
                    effectiveScore = Math.max(primarySim, centroidSim * 0.96);
                }
            }

            if (effectiveScore >= threshold && effectiveScore > bestScore) {
                bestScore = effectiveScore;
                bestCluster = cluster;
            }
        }

        if (bestCluster) {
            bestCluster.members.push(candidate);
            for (const key of candidate.sourceKeys) {
                bestCluster.sourceKeys.add(key);
            }
            bestCluster.centroid = buildClusterCentroid(bestCluster.members, idfMap);
        } else {
            const sourceKeys = new Set<string>(candidate.sourceKeys);
            clusters.push({
                members: [candidate],
                sourceKeys,
                centroid: buildClusterCentroid([candidate], idfMap),
            });
        }
    }

    return clusters.map((cluster) => {
        const items = cluster.members.map((m) => m.article);
        const sources = Array.from(
            new Set(items.map((item) => item.source).filter((s): s is string => Boolean(s)))
        );
        return {
            id: items[0].id || '', // Use newest as primary
            primary: items[0],
            related: items.slice(1),
            count: items.length,
            sources,
            isCluster: items.length > 1,
        };
    });
}

/**
 * Finds unread articles that should be automatically marked as read because they
 * belong to a story cluster the user has already read:
 * 1. Any unread member of a read cluster that received at least one newly arrived
 *    article (covering both the new arrival itself and any unread siblings that
 *    merged into the cluster with it).
 * 2. Any unread member that newly merged into a read cluster compared to `prevArticles`
 *    (e.g., due to cluster centroid / IDF updates on refresh).
 *
 * Does NOT auto-mark already-present unread siblings when neither a new arrival
 * nor a cluster merge occurred (so manually reading 1 source in an existing cluster
 * still lets the user inspect the other sources if they wish).
 */
export function findNewlyArrivedRelatedReadArticles<T extends Partial<NewsArticle>>(
    articles: T[] | null | undefined,
    readIds: Set<string> | Iterable<string> | null | undefined,
    newlyArrivedIds: Set<string> | Iterable<string> | null | undefined,
    options: FindNewlyArrivedRelatedOptions<T> = {}
): T[] {
    if (!Array.isArray(articles) || articles.length < 2) return [];
    const readSet = readIds instanceof Set ? readIds : new Set<string>(readIds || []);
    const arrivalSet = newlyArrivedIds instanceof Set ? newlyArrivedIds : new Set<string>(newlyArrivedIds || []);
    if (readSet.size === 0) return [];

    const { prevArticles = null, ...clusterOptions } = options || {};
    const hasPrevSnapshot = Array.isArray(prevArticles) && prevArticles.length > 0;
    if (arrivalSet.size === 0 && !hasPrevSnapshot) return [];

    // Track which unread article IDs were ALREADY clustered with a read article before this refresh
    let previouslyInReadCluster: Set<string> | null = null;
    if (hasPrevSnapshot && prevArticles) {
        previouslyInReadCluster = new Set<string>();
        const prevClusters = clusterArticles(prevArticles, clusterOptions);
        for (const cluster of prevClusters) {
            if (!cluster.isCluster) continue;
            const members = [cluster.primary, ...(cluster.related || [])].filter(Boolean);
            const hadRead = members.some((article) => article?.id && readSet.has(article.id));
            if (!hadRead) continue;
            for (const article of members) {
                if (article?.id && !readSet.has(article.id)) {
                    previouslyInReadCluster.add(article.id);
                }
            }
        }
    }

    const clusters = clusterArticles(articles, clusterOptions);
    const toAutoRead: T[] = [];
    const seenAutoReadIds = new Set<string>();

    for (const cluster of clusters) {
        if (!cluster.isCluster) continue;
        const members = [cluster.primary, ...(cluster.related || [])].filter(Boolean);
        const hasAlreadyRead = members.some((article) => article?.id && readSet.has(article.id));
        if (!hasAlreadyRead) continue;

        const hasNewArrivalInCluster = members.some((article) => article?.id && arrivalSet.has(article.id));

        for (const article of members) {
            if (!article?.id || readSet.has(article.id) || seenAutoReadIds.has(article.id)) continue;

            const isNewArrival = arrivalSet.has(article.id);
            const newlyMergedIntoReadCluster =
                previouslyInReadCluster !== null && !previouslyInReadCluster.has(article.id);

            if (isNewArrival || hasNewArrivalInCluster || newlyMergedIntoReadCluster) {
                seenAutoReadIds.add(article.id);
                toAutoRead.push(article);
            }
        }
    }

    return toAutoRead;
}
