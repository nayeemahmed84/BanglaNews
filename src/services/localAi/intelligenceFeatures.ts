/**
 * Extended On-Device AI Intelligence Features
 *
 * Uses existing local AI infrastructure (runLocalGeneration, runLocalStructuredJson,
 * analyzeImageWithLocalVision, hybrid search, article_embeddings, ai_cache, boilerplateRepository)
 * with grounded Offline Bangla NLP fallbacks for every feature.
 */

import {
    getAiCacheEntry,
    saveAiCacheEntry,
} from '../database/repositories/aiRepository.js';
import { recordCleanerObservations } from '../database/repositories/boilerplateRepository.js';
import {
    searchArticles,
    searchResultToArticle,
    type SearchResult,
} from '../search.js';
import {
    analyzeImageWithLocalVision,
    detectTextLanguage,
    runLocalGeneration,
    runLocalStructuredJson,
} from './generativeEngine.js';
import {
    classifyCategorySemantic,
    computeBuiltinSemanticVector,
    cosineSimilarity,
} from './embeddingEngine.js';
import {
    analyzeArticleIntelligence,
    type ArticleMood,
} from '../../utils/feedIntelligence.js';
import { extractTrendingEntities } from '../../utils/banglaNer.js';
import {
    normalizeBanglaText,
    splitIntoSentences,
    stripHtmlTags,
} from '../../utils/articleCleaner.js';
import { generateExtractiveSummary } from '../../utils/textAnalysis.js';
import { getValidTimestamp } from '../../utils/dateUtils.js';
import type { NewsArticle, ReadingHistory } from '../../types/index.js';

function shortHash(input: string): string {
    let h = 5381;
    for (let i = 0; i < input.length; i++) {
        h = ((h << 5) + h) ^ input.charCodeAt(i);
    }
    return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------------------
// 1. Headline De-Clickbaiting (Factual 1-Line Rewrite)
// ---------------------------------------------------------------------------

export interface DeClickbaitResult {
    originalTitle: string;
    factualHeadline: string;
    provider: string;
    isRewritten: boolean;
}

export async function rewriteClickbaitHeadline(
    article: Partial<NewsArticle>,
    options: { forceRefresh?: boolean } = {}
): Promise<DeClickbaitResult> {
    const originalTitle = normalizeBanglaText(article.title || '').trim();
    const rawBody = stripHtmlTags(article.content || article.summary || article.shortContent || '').trim();
    const cacheKey = `declickbait::${article.id || shortHash(originalTitle)}::${shortHash(originalTitle)}`;

    if (!options.forceRefresh) {
        try {
            const cached = await getAiCacheEntry<DeClickbaitResult>(cacheKey);
            if (cached?.payload?.factualHeadline) return cached.payload;
        } catch {
            // ignore
        }
    }

    // Offline factual fallback: pick first concrete informative sentence from the lead/body
    const sentences = splitIntoSentences(normalizeBanglaText(rawBody))
        .map((s) => s.trim())
        .filter((s) => s.length >= 24 && s.length <= 140 && s !== originalTitle);
    const offlineHeadline = sentences[0]
        ? sentences[0].replace(/[।!?]+$/, '')
        : originalTitle.replace(/[!?]{2,}/g, '').replace(/(?:জানলে অবাক হবেন|যা বললেন|যা ঘটল|ভিডিও ভাইরাল)/gi, '').trim();

    const isBangla = detectTextLanguage(originalTitle) === 'bn';
    const gen = await runLocalGeneration({
        systemPrompt: `You are a neutral news copy editor. Rewrite the clickbait headline into ONE crisp, factual, non-sensational headline (max 95 characters) grounded strictly in the article body. ${isBangla ? 'Write in Bangla (বাংলা).' : 'Write in English.'} Output ONLY the headline.`,
        prompt: `Clickbait Headline: ${originalTitle}\n\nArticle:\n${rawBody.slice(0, 1800)}`,
        maxTokens: 90,
        temperature: 0.15,
        timeoutMs: 20000,
    });

    if (gen?.text) {
        const cleaned = normalizeBanglaText(gen.text).replace(/^["'“”]+|["'“”।]+$/g, '').trim();
        if (cleaned.length >= 12 && cleaned.length <= 140) {
            const res: DeClickbaitResult = {
                originalTitle,
                factualHeadline: cleaned,
                provider: gen.provider,
                isRewritten: cleaned !== originalTitle,
            };
            void saveAiCacheEntry(cacheKey, 'declickbait', gen.provider, res).catch(() => {});
            return res;
        }
    }

    return {
        originalTitle,
        factualHeadline: offlineHeadline || originalTitle,
        provider: 'Offline NLP',
        isRewritten: Boolean(offlineHeadline && offlineHeadline !== originalTitle),
    };
}

// ---------------------------------------------------------------------------
// 2. Structured Key Facts Extraction (Who / What / When / Where / Numbers)
// ---------------------------------------------------------------------------

export interface ArticleKeyFactsPayload {
    who: string[];
    what: string;
    when: string;
    where: string[];
    numbers: string[];
    factVsOpinion: string;
    pullQuote: string;
    bullets: string[];
    provider: string;
}

function buildOfflineKeyFacts(article: Partial<NewsArticle>): ArticleKeyFactsPayload {
    const title = normalizeBanglaText(article.title || '').trim();
    const body = normalizeBanglaText(
        stripHtmlTags(article.content || article.summary || article.shortContent || '')
    ).trim();
    const combined = `${title} ${body}`;

    const whoSents = splitIntoSentences(body).map((s) => ({ title: s }));
    const entities = extractTrendingEntities(
        [{ title }, { title }, ...whoSents.slice(0, 6), ...whoSents.slice(0, 6)],
        10
    );
    const who = entities.filter((e) => e.type === 'person' || e.type === 'org').map((e) => e.text).slice(0, 4);
    const where = entities.filter((e) => e.type === 'location').map((e) => e.text).slice(0, 3);

    // Extract quantitative facts (amounts, %, counts, currency)
    const numRegex = /(?:[০-৯0-9]+(?:[.,][০-৯0-9]+)?\s*(?:কোটি|লাখ|হাজার|শতাংশ|%|টাকা|ডলার|জন|টি|মিটার|কিলোমিটার|বছর|দিন|মাস|crore|lakh|million|billion|usd))/gi;
    const numbers = Array.from(new Set((combined.match(numRegex) || []).map((s) => s.trim()))).slice(0, 5);

    // Extract date/time cue
    const dateMatch = combined.match(/(?:আজ|গতকাল|আগামীকাল|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার|রবিবার|[০-৯0-9]{1,2}\s+(?:জানুয়ারি|ফেব্রুয়ারি|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর))/);
    const when = dateMatch?.[0] || '';

    // Extract direct quote if available
    const quoteMatch = body.match(/[“"‘]([^”"’]{25,180})[”"’]/);
    const pullQuote = quoteMatch?.[1]?.trim() || '';

    const sents = splitIntoSentences(body).filter((s) => s.length >= 28 && s.length <= 180);
    const what = generateExtractiveSummary(body || title, title, { maxChars: 180, maxSentences: 1 }) || title;
    const bullets = sents.slice(0, 3);
    const isOpinion = /মতামত|বিশ্লেষণ|সম্পাদকীয়|কলাম|opinion|editorial|column/i.test(
        `${title} ${article.category || ''}`
    );

    return {
        who,
        what,
        when,
        where,
        numbers,
        factVsOpinion: isOpinion ? 'মতামত বা বিশ্লেষণধর্মী প্রতিবেদন।' : 'তথ্যভিত্তিক (Factual) সংবাদ।',
        pullQuote,
        bullets,
        provider: 'Offline NLP',
    };
}

export async function extractArticleKeyFacts(
    article: Partial<NewsArticle>,
    options: { forceRefresh?: boolean } = {}
): Promise<ArticleKeyFactsPayload> {
    const title = normalizeBanglaText(article.title || '').trim();
    const body = stripHtmlTags(article.content || article.summary || article.shortContent || '').trim();
    const cacheKey = `keyfacts::${article.id || shortHash(title)}::${shortHash(title + body.slice(0, 500))}`;

    if (!options.forceRefresh) {
        try {
            const cached = await getAiCacheEntry<ArticleKeyFactsPayload>(cacheKey);
            if (cached?.payload?.what) return cached.payload;
        } catch {
            // ignore
        }
    }

    const offline = buildOfflineKeyFacts(article);
    const isBangla = detectTextLanguage(`${title} ${body.slice(0, 200)}`) === 'bn';

    const jsonRes = await runLocalStructuredJson<Partial<ArticleKeyFactsPayload>>(
        {
            systemPrompt: `Extract strictly grounded key facts from the news article as JSON ONLY. ${isBangla ? 'Values in Bangla (বাংলা).' : 'Values in English.'} Format:\n{"who":["people/orgs"],"what":"1-sentence core event","when":"date/time or empty","where":["locations"],"numbers":["key stats/amounts"],"factVsOpinion":"short factual vs opinion label","pullQuote":"best verbatim quote from article or empty","bullets":["3 concise factual takeaway bullets"]}`,
            prompt: `Headline: ${title}\nSource: ${article.source || ''}\n\nArticle:\n${body.slice(0, 4000)}`,
            maxTokens: 520,
            temperature: 0.1,
            timeoutMs: 30000,
        },
        (val): val is Partial<ArticleKeyFactsPayload> =>
            Boolean(val && typeof val === 'object' && typeof (val as Partial<ArticleKeyFactsPayload>).what === 'string')
    );

    if (jsonRes?.data?.what) {
        const d = jsonRes.data;
        const result: ArticleKeyFactsPayload = {
            who: Array.isArray(d.who) ? d.who.map(String).filter(Boolean).slice(0, 5) : offline.who,
            what: (d.what ?? '').trim(),
            when: typeof d.when === 'string' && d.when.trim() ? d.when.trim() : offline.when,
            where: Array.isArray(d.where) ? d.where.map(String).filter(Boolean).slice(0, 4) : offline.where,
            numbers: Array.isArray(d.numbers) ? d.numbers.map(String).filter(Boolean).slice(0, 6) : offline.numbers,
            factVsOpinion: typeof d.factVsOpinion === 'string' && d.factVsOpinion.trim()
                ? d.factVsOpinion.trim()
                : offline.factVsOpinion,
            pullQuote: typeof d.pullQuote === 'string' ? d.pullQuote.trim() : offline.pullQuote,
            bullets: Array.isArray(d.bullets) && d.bullets.length > 0
                ? d.bullets.map(String).filter(Boolean).slice(0, 3)
                : offline.bullets,
            provider: jsonRes.provider,
        };
        void saveAiCacheEntry(cacheKey, 'key_facts', jsonRes.provider, result).catch(() => {});
        return result;
    }

    return offline;
}

export interface PhotoCardPresets {
    pullQuote: string;
    bullets: string[];
    provider: string;
}

export async function extractPhotoCardPresets(
    article: Partial<NewsArticle>
): Promise<PhotoCardPresets> {
    const facts = await extractArticleKeyFacts(article);
    const quoteFallback =
        facts.pullQuote ||
        facts.what ||
        (facts.bullets[0] ?? normalizeBanglaText(article.title || ''));
    return {
        pullQuote: quoteFallback,
        bullets: facts.bullets.length > 0 ? facts.bullets : [facts.what].filter(Boolean),
        provider: facts.provider,
    };
}

// ---------------------------------------------------------------------------
// 3. Background Context & Glossary ("প্রেক্ষাপট কী?")
// ---------------------------------------------------------------------------

export interface BackgroundContextPayload {
    background: string;
    glossary: Array<{ term: string; explanation: string }>;
    relatedArticles: NewsArticle[];
    provider: string;
}

export async function explainArticleBackground(
    article: Partial<NewsArticle>
): Promise<BackgroundContextPayload> {
    const title = normalizeBanglaText(article.title || '').trim();
    const body = stripHtmlTags(article.content || article.summary || '').trim();
    const cacheKey = `background::${article.id || shortHash(title)}`;

    try {
        const cached = await getAiCacheEntry<BackgroundContextPayload>(cacheKey);
        if (cached?.payload?.background) return cached.payload;
    } catch {
        // ignore
    }

    // Pull related past coverage from local SQLite hybrid search
    const entities = extractTrendingEntities([article, article], 4);
    const searchTerms = entities.map((e) => e.text).slice(0, 2).join(' ') || title.split(/\s+/).slice(0, 4).join(' ');
    let relatedArticles: NewsArticle[] = [];
    try {
        const resp = await searchArticles({
            query: searchTerms,
            limit: 6,
            semantic: true,
        });
        relatedArticles = resp.results
            .filter((r) => r.id !== article.id)
            .slice(0, 4)
            .map(searchResultToArticle);
    } catch {
        relatedArticles = [];
    }

    const pastContextText = relatedArticles
        .map((r, i) => `[${i + 1}] ${r.source}: ${r.title} — ${(r.shortContent || '').slice(0, 140)}`)
        .join('\n');

    const offlineBackground = relatedArticles.length > 0
        ? `আর্কাইভে এ বিষয়ের সঙ্গে সংশ্লিষ্ট আরও ${relatedArticles.length}টি প্রতিবেদন পাওয়া গেছে। সাম্প্রতিক প্রেক্ষাপট: ${relatedArticles[0].title} (${relatedArticles[0].source})।`
        : 'এই প্রতিবেদনটির আগের কোনো সংশ্লিষ্ট খবর এখনো লোকাল আর্কাইভে সংরক্ষিত নেই।';

    const jsonRes = await runLocalStructuredJson<{
        background?: string;
        glossary?: Array<{ term?: string; explanation?: string }>;
    }>(
        {
            systemPrompt:
                'You are a knowledgeable Bengali news explainer. Provide brief historical/news background and define 2–4 unfamiliar acronyms, institutions, laws, or terms mentioned in the article. Respond ONLY in JSON with Bangla (বাংলা) values:\n{"background":"2-3 concise sentences of context","glossary":[{"term":"term","explanation":"1 short sentence"}]}',
            prompt: `Headline: ${title}\n\nArticle:\n${body.slice(0, 2800)}\n\nRelated Archive Reports:\n${pastContextText || 'None'}`,
            maxTokens: 520,
            temperature: 0.2,
            timeoutMs: 32000,
        },
        (val): val is { background?: string; glossary?: Array<{ term?: string; explanation?: string }> } =>
            Boolean(val && typeof val === 'object' && typeof (val as { background?: string }).background === 'string')
    );

    if (jsonRes?.data?.background) {
        const glossary = Array.isArray(jsonRes.data.glossary)
            ? jsonRes.data.glossary
                  .filter((g) => g?.term && g?.explanation)
                  .map((g) => ({ term: String(g.term).trim(), explanation: String(g.explanation).trim() }))
                  .slice(0, 5)
            : [];
        const result: BackgroundContextPayload = {
            background: jsonRes.data.background.trim(),
            glossary,
            relatedArticles,
            provider: jsonRes.provider,
        };
        void saveAiCacheEntry(cacheKey, 'background', jsonRes.provider, result, 3 * 24 * 60 * 60 * 1000).catch(() => {});
        return result;
    }

    return {
        background: offlineBackground,
        glossary: [],
        relatedArticles,
        provider: 'Offline Archive Search',
    };
}

// ---------------------------------------------------------------------------
// 4. LLM-Assisted Category & Mood Verification for Ambiguous Items
// ---------------------------------------------------------------------------

export interface VerifiedMetaResult {
    category: string;
    mood: ArticleMood;
    provider: string;
    verifiedByLlm: boolean;
}

const VALID_CATEGORIES = [
    'Politics', 'Sports', 'Entertainment', 'Business', 'Technology', 'Health', 'World', 'Lifestyle', 'General',
];
const VALID_MOODS: ArticleMood[] = ['uplifting', 'informative', 'distressing'];

export async function verifyCategoryAndMoodForAmbiguous(
    article: Partial<NewsArticle>,
    options: { confidenceThreshold?: number } = {}
): Promise<VerifiedMetaResult> {
    const threshold = options.confidenceThreshold ?? 0.22;
    const text = `${article.title || ''} ${stripHtmlTags(article.summary || article.shortContent || '').slice(0, 260)}`;
    const sem = classifyCategorySemantic(text, 0.14);
    const intel = analyzeArticleIntelligence(article);

    const isAmbiguousCategory = sem.category === 'General' || sem.confidence < threshold;
    const isBorderlineMood = intel.mood === 'informative' && (intel.sentiment !== 'neutral' || intel.isClickbait);

    if (!isAmbiguousCategory && !isBorderlineMood) {
        return {
            category: sem.category,
            mood: intel.mood,
            provider: 'Built-in Classifier',
            verifiedByLlm: false,
        };
    }

    const cacheKey = `verify_meta::${article.id || shortHash(text)}`;
    try {
        const cached = await getAiCacheEntry<VerifiedMetaResult>(cacheKey);
        if (cached?.payload?.category) return cached.payload;
    } catch {
        // ignore
    }

    const jsonRes = await runLocalStructuredJson<{ category?: string; mood?: string }>(
        {
            systemPrompt: `Classify this Bengali/English news item into JSON ONLY:\n{"category":"one of ${VALID_CATEGORIES.join('|')}","mood":"one of uplifting|informative|distressing"}`,
            prompt: text,
            maxTokens: 80,
            temperature: 0.0,
            timeoutMs: 12000,
        },
        (val): val is { category?: string; mood?: string } => Boolean(val && typeof val === 'object')
    );

    if (jsonRes?.data) {
        const cat = VALID_CATEGORIES.includes(String(jsonRes.data.category))
            ? String(jsonRes.data.category)
            : sem.category;
        const mood = VALID_MOODS.includes(String(jsonRes.data.mood) as ArticleMood)
            ? (String(jsonRes.data.mood) as ArticleMood)
            : intel.mood;
        const res: VerifiedMetaResult = {
            category: cat,
            mood,
            provider: jsonRes.provider,
            verifiedByLlm: true,
        };
        void saveAiCacheEntry(cacheKey, 'verify_meta', jsonRes.provider, res).catch(() => {});
        return res;
    }

    return {
        category: sem.category,
        mood: intel.mood,
        provider: 'Built-in Classifier',
        verifiedByLlm: false,
    };
}

// ---------------------------------------------------------------------------
// 5. Smarter Scraper / Cleaner Self-Healing Classifier
// ---------------------------------------------------------------------------

export type BoilerplateBlockLabel = 'promo' | 'newsletter' | 'related_links' | 'article_body';

export interface ClassifiedBlockResult {
    block: string;
    label: BoilerplateBlockLabel;
    isJunk: boolean;
}

const JUNK_BLOCK_HEURISTIC = /(?:আরও\s+পড়ুন|আরও\s+পড়ুন|সাবস্ক্রাইব|ফলো\s+করুন|বিজ্ঞাপন|আমাদের\s+চ্যানেল|গুগল\s+নিউজ|read\s+more|subscribe|follow\s+us|newsletter|sponsored)/i;

export async function classifySuspectBoilerplateBlocks(
    sourceId: string,
    articleId: string,
    blocks: string[]
): Promise<{ results: ClassifiedBlockResult[]; recordedJunkCount: number; provider: string }> {
    const cleanBlocks = blocks.map((b) => normalizeBanglaText(b).trim()).filter((b) => b.length >= 10).slice(0, 12);
    if (cleanBlocks.length === 0) {
        return { results: [], recordedJunkCount: 0, provider: 'Offline Heuristic' };
    }

    const validLabels: BoilerplateBlockLabel[] = ['promo', 'newsletter', 'related_links', 'article_body'];
    let results: ClassifiedBlockResult[] | null = null;
    let provider = 'Offline Heuristic';

    const jsonRes = await runLocalStructuredJson<{ labels?: string[] }>(
        {
            systemPrompt:
                'Classify each numbered webpage text block extracted from a news article. Return JSON ONLY: {"labels":["promo"|"newsletter"|"related_links"|"article_body", ...]} matching the exact count and order.',
            prompt: cleanBlocks.map((b, i) => `[${i}] ${b.slice(0, 220)}`).join('\n'),
            maxTokens: 160,
            temperature: 0.0,
            timeoutMs: 18000,
        },
        (val): val is { labels?: string[] } =>
            Boolean(val && typeof val === 'object' && Array.isArray((val as { labels?: unknown[] }).labels))
    );

    if (jsonRes?.data?.labels && jsonRes.data.labels.length === cleanBlocks.length) {
        provider = jsonRes.provider;
        results = cleanBlocks.map((block, i) => {
            const raw = String(jsonRes.data.labels?.[i] || 'article_body').toLowerCase() as BoilerplateBlockLabel;
            const label: BoilerplateBlockLabel = validLabels.includes(raw) ? raw : 'article_body';
            return { block, label, isJunk: label !== 'article_body' };
        });
    } else {
        results = cleanBlocks.map((block) => {
            const junk = JUNK_BLOCK_HEURISTIC.test(block);
            return {
                block,
                label: junk ? 'promo' : 'article_body',
                isJunk: junk,
            };
        });
    }

    const junkBlocks = results.filter((r) => r.isJunk);
    if (sourceId && junkBlocks.length > 0) {
        await recordCleanerObservations(sourceId, articleId, {
            suspectBlockTexts: junkBlocks.map((r) => r.block),
        }).catch(() => {});
    }

    return { results, recordedJunkCount: junkBlocks.length, provider };
}

// ---------------------------------------------------------------------------
// 6. Natural-Language Local Archive RAG ("আর্কাইভ থেকে উত্তর নিন")
// ---------------------------------------------------------------------------

export interface ArchiveRagResponse {
    answer: string;
    citations: SearchResult[];
    provider: string;
}

export async function askArchiveQuestion(
    query: string,
    options: {
        limit?: number;
        onToken?: (delta: string, fullText: string) => void;
        signal?: AbortSignal;
    } = {}
): Promise<ArchiveRagResponse> {
    const trimmed = query.trim();
    if (!trimmed) {
        return { answer: '', citations: [], provider: 'Offline Archive RAG' };
    }

    const searchResp = await searchArticles({
        query: trimmed,
        limit: options.limit ?? 6,
        semantic: true,
        highlight: false,
    });
    const citations = searchResp.results.slice(0, 6);

    if (citations.length === 0) {
        return {
            answer: 'আপনার লোকাল আর্কাইভে এই প্রশ্নের সাথে মিলে এমন কোনো প্রতিবেদন পাওয়া যায়নি।',
            citations: [],
            provider: 'Offline Archive RAG',
        };
    }

    const contextBlock = citations
        .map(
            (c, i) =>
                `[${i + 1}] ${c.source} (${c.pubDate ? new Date(c.pubDate).toLocaleDateString('bn-BD') : 'তারিখ অজানা'}): ${c.title}\n${stripHtmlTags(c.snippet).slice(0, 260)}`
        )
        .join('\n\n');

    const isBangla = detectTextLanguage(trimmed) === 'bn';
    const gen = await runLocalGeneration({
        systemPrompt: `You are a local news archive research assistant. Answer the user's question strictly using the retrieved news reports below, citing source numbers like [1], [2]. Never invent facts. ${isBangla ? 'Write in clear, concise Bangla (বাংলা).' : 'Write in clear, concise English.'}`,
        prompt: `Question: ${trimmed}\n\nRetrieved Reports:\n${contextBlock}`,
        maxTokens: 420,
        temperature: 0.2,
        timeoutMs: 35000,
        onToken: options.onToken,
        signal: options.signal,
    });

    if (gen?.text) {
        return {
            answer: gen.text,
            citations,
            provider: gen.provider,
        };
    }

    // Grounded offline synthesis across top retrieved reports
    const offlineSummary = citations
        .slice(0, 4)
        .map((c, i) => `[${i + 1}] ${c.source}: ${c.title}`)
        .join('\n');
    const answer = `সংরক্ষিত আর্কাইভে সংশ্লিষ্ট ${citations.length}টি প্রতিবেদন পাওয়া গেছে:\n${offlineSummary}`;
    options.onToken?.(answer, answer);
    return {
        answer,
        citations,
        provider: 'Offline Archive RAG',
    };
}

// ---------------------------------------------------------------------------
// 7. Storyline / "What Changed Since Yesterday" Timeline
// ---------------------------------------------------------------------------

export interface StorylineTimelinePayload {
    events: Array<{
        articleId: string;
        title: string;
        source: string;
        dateLabel: string;
        timestamp: number;
    }>;
    deltaSummary: string;
    provider: string;
}

export async function buildStorylineTimeline(
    currentArticle: Partial<NewsArticle>,
    candidateArticles: Partial<NewsArticle>[] = [],
    maxDays = 14
): Promise<StorylineTimelinePayload> {
    const now = Date.now();
    const cutoff = now - maxDays * 24 * 60 * 60 * 1000;
    const targetVec = computeBuiltinSemanticVector(
        `${currentArticle.title || ''} ${currentArticle.title || ''} ${stripHtmlTags(currentArticle.summary || currentArticle.shortContent || '').slice(0, 260)}`
    );

    let pool: Partial<NewsArticle>[] = candidateArticles;
    if (pool.length === 0) {
        const keywords = extractTrendingEntities([currentArticle, currentArticle], 3)
            .map((e) => e.text)
            .slice(0, 2)
            .join(' ');
        if (keywords) {
            try {
                const resp = await searchArticles({ query: keywords, limit: 20, semantic: true });
                pool = resp.results.map(searchResultToArticle);
            } catch {
                pool = [];
            }
        }
    }

    const scored = pool
        .filter((a) => a?.id && a.id !== currentArticle.id)
        .map((a) => {
            const ts = getValidTimestamp(a) ?? 0;
            if (ts > 0 && ts < cutoff) return null;
            const vec = computeBuiltinSemanticVector(
                `${a.title || ''} ${stripHtmlTags(a.summary || a.shortContent || '').slice(0, 220)}`
            );
            const sim = cosineSimilarity(targetVec, vec);
            return sim >= 0.34 ? { article: a, sim, ts } : null;
        })
        .filter((x): x is { article: Partial<NewsArticle>; sim: number; ts: number } => Boolean(x))
        .sort((a, b) => a.ts - b.ts)
        .slice(-6);

    const events = [
        ...scored.map((s) => ({
            articleId: String(s.article.id),
            title: s.article.title || '',
            source: s.article.source || '',
            dateLabel: s.ts > 0 ? new Date(s.ts).toLocaleDateString('bn-BD') : 'সাম্প্রতিক',
            timestamp: s.ts,
        })),
        {
            articleId: String(currentArticle.id || 'current'),
            title: currentArticle.title || '',
            source: currentArticle.source || '',
            dateLabel: 'সর্বশেষ',
            timestamp: getValidTimestamp(currentArticle) ?? now,
        },
    ];

    if (events.length <= 1) {
        return {
            events,
            deltaSummary: 'এই বিষয়ের আগের কোনো ধারাবাহিক প্রতিবেদন এখনো পাওয়া যায়নি।',
            provider: 'Offline Timeline',
        };
    }

    const timelinePrompt = events
        .map((e, i) => `${i + 1}. [${e.dateLabel} | ${e.source}] ${e.title}`)
        .join('\n');
    const gen = await runLocalGeneration({
        systemPrompt:
            'Summarize in 2 concise Bangla (বাংলা) sentences what NEW developments happened in the latest report compared to the earlier reports.',
        prompt: timelinePrompt,
        maxTokens: 180,
        temperature: 0.2,
        timeoutMs: 22000,
    });

    const fallbackDelta = `পূর্বের ${events.length - 1}টি প্রতিবেদনের পর সর্বশেষ আপডেটে (${events[events.length - 1].source}) নতুন তথ্য যুক্ত হয়েছে: “${events[events.length - 1].title}”।`;
    return {
        events,
        deltaSummary: gen?.text?.trim() || fallbackDelta,
        provider: gen?.provider || 'Offline Timeline',
    };
}

// ---------------------------------------------------------------------------
// 8. Weekly Reading Insights & Blind-Spot Reflection
// ---------------------------------------------------------------------------

export interface WeeklyReadingInsightsPayload {
    totalLast7Days: number;
    moodBreakdown: Record<ArticleMood, number>;
    sourceDiversityScore: number; // 0..100
    blindSpots: string[];
    reflection: string;
    provider: string;
}

export async function generateWeeklyReadingInsights(
    readingHistory: ReadingHistory | null | undefined,
    allFeedArticles: NewsArticle[] = []
): Promise<WeeklyReadingInsightsPayload> {
    const records = readingHistory?.records ? Object.values(readingHistory.records) : [];
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const recent = records.filter((r) => {
        const ts = r.readAt ? Date.parse(r.readAt) : NaN;
        return Number.isFinite(ts) ? ts >= cutoff : true;
    });

    const moodBreakdown: Record<ArticleMood, number> = {
        uplifting: 0,
        informative: 0,
        distressing: 0,
    };
    const sourceCounts = new Map<string, number>();
    const readCategories = new Set<string>();

    for (const rec of recent) {
        const intel = analyzeArticleIntelligence(rec.title || '');
        moodBreakdown[intel.mood]++;
        if (rec.source) sourceCounts.set(rec.source, (sourceCounts.get(rec.source) ?? 0) + 1);
        if (rec.category) readCategories.add(rec.category);
    }

    const uniqueSources = sourceCounts.size;
    const sourceDiversityScore = recent.length > 0
        ? Math.min(100, Math.round((uniqueSources / Math.min(6, Math.max(1, recent.length))) * 100))
        : 0;

    // Identify blind spots: active feed categories the user didn't read in the last 7 days
    const feedCatCounts = new Map<string, number>();
    for (const a of allFeedArticles) {
        if (a.category && a.category !== 'General') {
            feedCatCounts.set(a.category, (feedCatCounts.get(a.category) ?? 0) + 1);
        }
    }
    const blindSpots = Array.from(feedCatCounts.entries())
        .filter(([cat]) => !readCategories.has(cat))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([cat]) => cat);

    const offlineReflection =
        recent.length === 0
            ? 'গত ৭ দিনে এখনো কোনো প্রতিবেদন পড়া হয়নি। কিছু সংবাদ পড়লে এখানে আপনার পড়ার ভারসাম্য ও ব্লাইন্ড-স্পট দেখানো হবে।'
            : `গত ৭ দিনে আপনি ${uniqueSources}টি উৎস থেকে ${recent.length}টি খবর পড়েছেন। ` +
              `ইতিবাচক ${moodBreakdown.uplifting}টি, তথ্যমূলক ${moodBreakdown.informative}টি ও উদ্বেগজনক ${moodBreakdown.distressing}টি।` +
              (blindSpots.length > 0 ? ` আপনি এখনো ${blindSpots.join(', ')} বিভাগের খবর মিস করেছেন।` : '');

    if (recent.length >= 3) {
        const cacheKey = `weekly_insights::${recent.length}::${uniqueSources}::${blindSpots.join(',')}`;
        try {
            const cached = await getAiCacheEntry<WeeklyReadingInsightsPayload>(cacheKey);
            if (cached?.payload?.reflection) return cached.payload;
        } catch {
            // ignore
        }

        const gen = await runLocalGeneration({
            systemPrompt:
                'Give a warm, insightful 2-sentence weekly news reading reflection in Bangla (বাংলা) highlighting mood balance, source diversity, and one missed topic suggestion.',
            prompt: `Last 7 days read: ${recent.length}\nUnique sources: ${uniqueSources}\nMoods: uplifting=${moodBreakdown.uplifting}, informative=${moodBreakdown.informative}, distressing=${moodBreakdown.distressing}\nRead categories: ${Array.from(readCategories).join(', ') || 'None'}\nMissed major categories: ${blindSpots.join(', ') || 'None'}`,
            maxTokens: 180,
            temperature: 0.3,
            timeoutMs: 22000,
        });

        if (gen?.text && /[\u0980-\u09FF]/.test(gen.text)) {
            const payload: WeeklyReadingInsightsPayload = {
                totalLast7Days: recent.length,
                moodBreakdown,
                sourceDiversityScore,
                blindSpots,
                reflection: gen.text.trim(),
                provider: gen.provider,
            };
            void saveAiCacheEntry(cacheKey, 'weekly_insights', gen.provider, payload, 12 * 60 * 60 * 1000).catch(() => {});
            return payload;
        }
    }

    return {
        totalLast7Days: recent.length,
        moodBreakdown,
        sourceDiversityScore,
        blindSpots,
        reflection: offlineReflection,
        provider: 'Offline Analytics',
    };
}

// ---------------------------------------------------------------------------
// 9. Multimodal Image OCR / Alt-Text / Caption (gemma3 / gemma4 / llava)
// ---------------------------------------------------------------------------

export async function imageUrlToDataUri(src: string): Promise<string | null> {
    if (!src) return null;
    if (src.startsWith('data:image/')) return src;
    try {
        const res = await fetch(src);
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string | null>((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
        });
    } catch {
        return null;
    }
}

export async function describeOrOcrImageLocally(
    imageSrc: string,
    mode: 'ocr' | 'caption' | 'alt-text' = 'caption'
): Promise<{ text: string; provider: string } | { error: string }> {
    const dataUri = await imageUrlToDataUri(imageSrc);
    if (!dataUri) {
        return { error: 'ছবিটি লোড করা যায়নি (CORS বা ফাইল ত্রুটি)।' };
    }

    const promptMap = {
        ocr: 'Extract ALL visible Bengali and English text from this image accurately, preserving line breaks. Output ONLY the extracted text.',
        caption: 'Write a crisp, factual 1-sentence news caption in Bangla (বাংলা) describing what is visible in this photo.',
        'alt-text': 'Write a concise accessible alt-text description in Bangla (বাংলা) (max 20 words).',
    };

    const res = await analyzeImageWithLocalVision(dataUri, promptMap[mode], {
        maxTokens: mode === 'ocr' ? 600 : 120,
        timeoutMs: 45000,
    });

    if (res?.text) {
        return { text: res.text.trim(), provider: res.provider };
    }

    return {
        error: 'ছবি বিশ্লেষণ বা OCR এর জন্য Ollama/LM Studio-তে ভিশন মডেল (যেমন gemma3:4b বা gemma4) চালু থাকতে হবে।',
    };
}
