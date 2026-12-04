
import {
    SUMMARY_CACHE_MAX_ENTRIES,
    SUMMARY_CACHE_TTL_MS,
    getSummaryFromDb,
    saveSummaryToDb,
    getFullSummaryFromDb,
    saveFullSummaryToDb,
    clearSummaryCacheInDb,
} from '../services/database/repositories/summaryCacheRepository.js';
import {
    getArticleById,
    updateArticleFullContent,
} from '../services/database/repositories/articlesRepository.js';
import {
    normalizeBanglaText,
    polishInlinePunctuation,
    splitIntoSentences,
    classifyTextBlock,
    stripHtmlTags,
} from './articleCleaner.js';
import { scrapeArticle } from '../services/articleScraper.js';
import { sanitizeArticleHtmlResult } from './sanitizeHtml.js';
import { parsePublicationDate } from './dateUtils.js';
import type { NewsArticle } from '../types';

export type Sentiment = 'positive' | 'negative' | 'neutral';

export interface NativeAiSummarizerInstance {
    summarize: (input: string) => Promise<string>;
    destroy?: () => void;
}

export interface NativeAiSummarizerFactory {
    capabilities: () => Promise<{ available: string }>;
    create: (options?: {
        type?: string;
        format?: string;
        length?: string;
        sharedContext?: string;
    }) => Promise<NativeAiSummarizerInstance>;
}

export interface NativeAiApi {
    summarizer?: NativeAiSummarizerFactory;
}

declare global {
    interface Window {
        ai?: NativeAiApi;
    }
}

export interface RequestArticleSummaryOptions {
    concurrency?: number;
    summarizerFn?: (content: string, title?: string) => Promise<string> | string;
}

// Common Bengali stopwords to exclude from trending analysis
const STOP_WORDS = new Set([
    'ও', 'এবং', 'কিন্তু', 'অথবা', 'তবে', 'জন্য', 'কারণে', 'দ্বারা', 'থেকে', 'চেয়ে',
    'পর', 'উপরে', 'নিচে', 'মধ্যে', 'কাছে', 'দিকে', 'কি', 'কেন', 'কিভাবে', 'কবে',
    'কোথায়', 'কোন', 'কে', 'কার', 'কাকে', 'যে', 'যা', 'যিনি', 'যারা', 'যার',
    'হলো', 'হচ্ছে', 'হব', 'হতে', 'হয়ে', 'আছে', 'নেই', 'ছিল', 'থাকবে', 'নয়',
    'না', 'নি', 'এই', 'ওই', 'সেই', 'সব', 'সকল', 'কিছু', 'অনেক', 'এক', 'দুই',
    'করা', 'করে', 'করেন', 'করছে', 'করছেন', 'শুরু', 'শেষ', 'বলা', 'বলে', 'বলেন',
    'নিয়ে', 'দিয়ে', 'গেছে', 'গেল', 'যাবে', 'যায়', 'আসা', 'আসে', 'আসেন', 'দেওয়া',
    'দেয়', 'দিতে', 'নেওয়া', 'নেয়', 'নিতে', 'আজ', 'কাল', 'গতকাল', 'আগামীকাল',
    'এখন', 'তখন', 'যখন', 'গুলি', 'গুলো', 'টি', 'টা', 'খানা', 'খানি', 'জন',
    'করেছে', 'করলেন', 'রয়েছে', 'রইল', 'এর', 'কে', 'তে', 'র', 'য়', 'বিষয়',
    'সাথে', 'সঙ্গে', 'উপর', 'নিচ', 'পাশ', 'সামনে', 'পিছনে', 'মত', 'মতো',
    'ভিডিও', 'ছবি', 'লাইভ', 'খবর', 'সংবাদ', 'আপডেট', 'বাংলাদেশ', 'ঢাকা',
    'দেশ', 'নতুন', 'বছর' // Often too generic for "trending" specific contexts, optional
]);

export function getTrendingTopics(
    newsArray: Partial<NewsArticle>[] | null | undefined,
    limit: number = 8
): string[] {
    if (!newsArray || newsArray.length === 0) return [];

    const wordCounts: Record<string, number> = {};

    newsArray.forEach(item => {
        if (!item.title) return;

        // Clean title: remove special chars, digits (except maybe years?), normalize spacing
        const cleanTitle = item.title
            .replace(/[।\-,|!?"'`:;()[\]{}]/g, ' ') // Remove punctuation
            .replace(/\s+/g, ' ')
            .trim();

        const words = cleanTitle.split(' ');

        words.forEach(word => {
            // Basic cleaning
            const w = word.trim();

            // Filter out small words, stopwords, numbers
            if (w.length < 3) return; // Skip very short words
            if (STOP_WORDS.has(w)) return;
            // Skip numbers
            if (/^[০-৯0-9]+$/.test(w)) return;

            if (wordCounts[w]) {
                wordCounts[w]++;
            } else {
                wordCounts[w] = 1;
            }
        });
    });

    // Convert to array and sort
    const sortedWords = Object.entries(wordCounts)
        .sort(([, countA], [, countB]) => countB - countA) // Descending count
        .filter(([, count]) => count > 1) // Must appear at least twice to be a "trend"
        .slice(0, limit)
        .map(([word]) => word);

    return sortedWords;
}

// Sentiment Analysis Rules
const SENTIMENT_RULES = {
    positive: [
        'জয়', 'সাফল্য', 'উন্নয়ন', 'খুশি', 'ভালো', 'সেরা', 'উপহার', 'ইতিবাচক', 'স্বীকৃতি',
        'রেকর্ড', 'স্বস্তি', 'সফল', 'পুরস্কার', 'গর্ব', 'উৎসব', 'আশা', 'নতুন', 'উদ্বোধন',
        'উন্নতি', 'জয়লাভ'
    ],
    negative: [
        'মৃত্যু', 'নিহত', 'হামলা', 'দুর্ঘটনা', 'শোক', 'অভিযোগ', 'গ্রেফতার', 'আটক', 'ক্ষতি',
        'অপরাধ', 'বিপদ', 'অসুস্থ', 'অস্থিরতা', 'বিস্ফোরণ', 'আগুন', 'খুন', 'ধর্ষণ', 'হুমকি',
        'নিখোঁজ', 'আহত', 'সংঘাত', 'ধর্ষণ', 'চুরি', 'ছিনতাই', 'মৃত', 'আগুনে'
    ]
};

export function analyzeSentiment(text: string | null | undefined): Sentiment {
    if (!text) return 'neutral';

    const t = text.toLowerCase();
    let score = 0;

    SENTIMENT_RULES.positive.forEach(word => {
        if (t.includes(word)) score++;
    });

    SENTIMENT_RULES.negative.forEach(word => {
        if (t.includes(word)) score--;
    });

    if (score > 0) return 'positive';
    if (score < 0) return 'negative';
    return 'neutral';
}

export const CLASSIFIER_CATEGORY_IDS: readonly string[] = Object.freeze([
    'Sports',
    'Politics',
    'Entertainment',
    'Business',
    'Technology',
    'Health',
    'World',
    'Lifestyle',
    'General'
]);

// Improved Categorization Logic
export function getSmartCategory(text: unknown): string {
    if (!text) return 'General';

    const normalize = (s: string): string => {
        if (!s) return '';
        let out = s.replace(/<[^>]+>/g, ' ');
        out = out.replace(/[.,/#!$%^&*;:{}=\-_`~()"'·…—––]/g, ' ');
        out = out.replace(/\s{2,}/g, ' ').trim();
        return out.toLowerCase();
    };

    const t = normalize(String(text));

    const CATEGORIES: Record<string, [string, number][]> = {
        Sports: [
            ['খেলা', 3], ['ক্রিকেট', 5], ['ফুটবল', 5], ['ম্যাচ', 3], ['টেস্ট', 2], ['সাকিব', 3], ['মেসি', 3], ['গোল', 2], ['উইকেট', 2], ['রান', 2], ['টুর্নামেন্ট', 2], ['বিশ্বকাপ', 4], ['বিপিএল', 4], ['আইপিএল', 4]
        ],
        Politics: [
            ['রাজনীতি', 5], ['নির্বাচন', 5], ['সরকার', 4], ['বিরোধী', 3], ['মন্ত্রি', 3], ['মন্ত্রিপরিষদ', 2], ['প্রধানমন্ত্রী', 4], ['বিজেপি', 3], ['বিএনপি', 4], ['আওয়ামী', 4], ['সভাপতি', 2], ['দল', 2], ['নেতা', 2], ['মিছিল', 3], ['বিক্ষোভ', 3], ['আন্দোলন', 4]
        ],
        Entertainment: [
            ['বিনোদন', 4], ['চলচ্চিত্র', 3], ['সিনেমা', 3], ['অভিনেতা', 3], ['অভিনেত্রী', 3], ['গান', 2], ['সিরিয়াল', 2], ['বলিউড', 3], ['ঢালিউড', 3], ['নাটক', 2], ['সেলিব্রিটি', 3]
        ],
        Business: [
            ['অর্থনীতি', 5], ['বাজেট', 4], ['শেয়ার', 4], ['স্টক', 4], ['ব্যাংক', 3], ['টাকা', 3], ['অর্থ', 3], ['বিনিয়োগ', 3], ['বাণিজ্য', 4], ['বাজার', 2], ['সঞ্চয়', 2]
        ],
        Technology: [
            ['প্রযুক্তি', 4], ['স্মার্টফোন', 4], ['মোবাইল', 3], ['কম্পিউটার', 3], ['ইন্টারনেট', 3], ['এআই', 4], ['ai', 2], ['গ্যাজেট', 3], ['অ্যাপ', 2], ['সফটওয়্যার', 3]
        ],
        Health: [
            ['স্বাস্থ্য', 4], ['কোভিড', 4], ['ভ্যাকসিন', 4], ['রোগ', 3], ['ডায়াবেটিস', 2], ['হাসপাতাল', 2], ['ডাক্তার', 2], ['ওষুধ', 2], ['ক্যান্সার', 2], ['ডেঙ্গু', 4]
        ],
        World: [
            ['প্রবাস', 2], ['বিশ্ব', 2], ['সংঘর্ষ', 3], ['আন্তর্জাতিক', 4], ['যুক্তরাষ্ট্র', 2], ['ভারত', 2], ['ফিলিস্তিন', 3], ['ইসরায়েল', 3], ['ইউক্রেন', 3], ['রাশিয়া', 3], ['ইউরোপ', 2]
        ],
        Lifestyle: [
            ['লাইফস্টাইল', 3], ['ভ্রমণ', 3], ['রান্না', 2], ['ফ্যাশন', 3], ['রেসিপি', 2], ['টিপস', 2]
        ]
    };

    const scores: Record<string, number> = {};
    for (const [cat, keywords] of Object.entries(CATEGORIES)) {
        let score = 0;
        for (const [kw, w] of keywords) {
            if (t.includes(kw)) {
                const occurrences = (t.split(kw).length - 1) || 1;
                score += w * occurrences;
            }
        }
        scores[cat] = score;
    }

    const entries = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const [bestCat, bestScore] = entries[0];

    return bestScore > 0 ? bestCat : 'General';
}

// Documented processing bounds for summary generation
export const MAX_SUMMARY_INPUT_CHARS = 6000;
export const MAX_SUMMARY_SENTENCES = 25;
export const SUMMARY_CONCURRENCY_LIMIT = 2;
export const FULL_SUMMARY_MIN_CONTENT_CHARS = 380;
export const MAX_CARD_SUMMARY_CHARS = 210;
export const HARD_MAX_CARD_SUMMARY_CHARS = 240;
export const BACKGROUND_SCRAPE_CONCURRENCY = 2;

const summaryCache = new Map<string, string>();
const summaryCacheTimestamps = new Map<string, number>();
const fullSummaryCache = new Map<string, string>();
const fullSummaryCacheTimestamps = new Map<string, number>();
const inFlightSummaries = new Map<string, Promise<string>>();
const inFlightFullSummaries = new Map<string, Promise<string>>();
const failedFullSummaryIds = new Set<string>();
const summaryListeners = new Map<string, Set<(summary: string) => void>>();

let activeSummaryWorkers = 0;
const summaryTaskQueue: Array<() => Promise<void>> = [];

let activeBgScrapeWorkers = 0;
const bgScrapeQueue: Array<{
    signal?: AbortSignal;
    run: () => Promise<void>;
    cancel: () => void;
}> = [];

// Cached native summarizer capability state
let cachedNativeCapability: 'available' | 'unavailable' | null = null;

const hashText = (str: unknown): string => {
    let hash = 5381;
    const input = String(str || '');
    for (let i = 0; i < input.length; i++) {
        hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
    }
    return (hash >>> 0).toString(36);
};

export const getSummaryContentHash = (content: unknown, title: string = ''): string =>
    hashText(`${title || ''}::${content || ''}`);

export const getSummaryCacheKey = (articleId: unknown, content: unknown, title: string = ''): string => {
    const idPart = String(articleId || 'anon');
    const contentPart = getSummaryContentHash(content, title);
    return `${idPart}::${contentPart}`;
};

export const resetSummaryMemoryCache = (): void => {
    summaryCache.clear();
    summaryCacheTimestamps.clear();
    fullSummaryCache.clear();
    fullSummaryCacheTimestamps.clear();
    inFlightSummaries.clear();
    inFlightFullSummaries.clear();
    failedFullSummaryIds.clear();
    summaryListeners.clear();
    cachedNativeCapability = null;
};

export const pruneSummaryMemoryCache = ({
    now = Date.now(),
    maxAgeMs = SUMMARY_CACHE_TTL_MS,
    validArticleIds,
}: {
    now?: number;
    maxAgeMs?: number;
    validArticleIds?: ReadonlySet<string>;
} = {}): number => {
    let removed = 0;
    const cutoff = maxAgeMs > 0 ? now - maxAgeMs : 0;

    for (const key of Array.from(summaryCache.keys())) {
        const cachedAt = summaryCacheTimestamps.get(key) ?? 0;
        const sepIdx = key.lastIndexOf('::');
        const articleId = sepIdx > 0 ? key.slice(0, sepIdx) : key;
        const expired = cutoff > 0 && cachedAt <= cutoff;
        const orphaned = validArticleIds ? !validArticleIds.has(articleId) : false;
        if (expired || orphaned) {
            summaryCache.delete(key);
            summaryCacheTimestamps.delete(key);
            removed++;
        }
    }

    for (const articleId of Array.from(fullSummaryCache.keys())) {
        const cachedAt = fullSummaryCacheTimestamps.get(articleId) ?? 0;
        const expired = cutoff > 0 && cachedAt <= cutoff;
        const orphaned = validArticleIds ? !validArticleIds.has(articleId) : false;
        if (expired || orphaned) {
            fullSummaryCache.delete(articleId);
            fullSummaryCacheTimestamps.delete(articleId);
            removed++;
        }
    }

    return removed;
};

export const clearSummaryCache = async (): Promise<void> => {
    resetSummaryMemoryCache();
    await clearSummaryCacheInDb();
};

const setCachedSummary = (key: string, value: string): void => {
    if (summaryCache.size >= SUMMARY_CACHE_MAX_ENTRIES) {
        const oldestKey = summaryCache.keys().next().value;
        if (oldestKey !== undefined) {
            summaryCache.delete(oldestKey);
            summaryCacheTimestamps.delete(oldestKey);
        }
    }
    summaryCache.set(key, value);
    summaryCacheTimestamps.set(key, Date.now());
};

const setFullCachedSummary = (articleId: string, value: string): void => {
    if (fullSummaryCache.size >= SUMMARY_CACHE_MAX_ENTRIES) {
        const oldestKey = fullSummaryCache.keys().next().value;
        if (oldestKey !== undefined) {
            fullSummaryCache.delete(oldestKey);
            fullSummaryCacheTimestamps.delete(oldestKey);
        }
    }
    fullSummaryCache.set(articleId, value);
    fullSummaryCacheTimestamps.set(articleId, Date.now());
};

export const subscribeArticleSummary = (
    articleId: string | null | undefined,
    listener: (summary: string) => void
): (() => void) => {
    if (!articleId) return () => {};
    const id = String(articleId);
    let set = summaryListeners.get(id);
    if (!set) {
        set = new Set();
        summaryListeners.set(id, set);
    }
    set.add(listener);
    return () => {
        const current = summaryListeners.get(id);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
            summaryListeners.delete(id);
        }
    };
};

const notifyArticleSummary = (articleId: string, summary: string): void => {
    const listeners = summaryListeners.get(articleId);
    if (!listeners) return;
    for (const listener of listeners) {
        try {
            listener(summary);
        } catch {
            // Isolate subscriber errors
        }
    }
};

const dateListeners = new Map<string, Set<(pubDate: string) => void>>();

export const subscribeArticleDate = (
    articleId: string | null | undefined,
    listener: (pubDate: string) => void
): (() => void) => {
    if (!articleId) return () => {};
    const id = String(articleId);
    let set = dateListeners.get(id);
    if (!set) {
        set = new Set();
        dateListeners.set(id, set);
    }
    set.add(listener);
    return () => {
        const current = dateListeners.get(id);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) dateListeners.delete(id);
    };
};

const notifyArticleDate = (articleId: string, pubDate: string): void => {
    const listeners = dateListeners.get(articleId);
    if (!listeners) return;
    for (const listener of listeners) {
        try {
            listener(pubDate);
        } catch {
            // Isolate subscriber errors
        }
    }
};

/**
 * Verifies that a background-scraped body actually relates to the card's headline,
 * preventing an unrelated sidebar/SPA/redirect article from being persisted or
 * shown as this card's summary.
 */
export const isScrapedContentRelevantToTitle = (
    articleTitle: string | null | undefined,
    scrapedBody: string | null | undefined,
    scrapedTitle?: string | null
): boolean => {
    if (!articleTitle || !scrapedBody) return true;
    const rawTokens = normalizeBanglaText(articleTitle)
        .toLowerCase()
        .split(/[\s,।?!:;\-–—|"'()[\]{}]+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    const uniqueTokens = Array.from(new Set(rawTokens));
    if (uniqueTokens.length < 3) return true;

    const haystack = normalizeBanglaText(`${scrapedTitle || ''} ${scrapedBody}`).toLowerCase();
    for (const token of uniqueTokens) {
        if (haystack.includes(token)) return true;
        // Handle Bengali/English inflections by matching a 4+ char stem prefix
        if (token.length >= 5 && haystack.includes(token.slice(0, token.length - 2))) {
            return true;
        }
    }
    return false;
};

const SUMMARY_LEADING_PREFIX_REGEX = /^(?:(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|staff\s*correspondent|online\s*desk)\s*[:\-–—|]+\s*|(?:ঢাকা|চট্টগ্রাম|সিলেট|রাজশাহী|খুলনা|বরিশাল|রংপুর|ময়মনসিংহ|কুমিল্লা|গাজীপুর|নারায়ণগঞ্জ|কক্সবাজার|যশোর|বগুড়া|লন্ডন|ওয়াশিংটন|নিউইয়র্ক|নয়াদিল্লি|কলকাতা|DHAKA|CHATTOGRAM|CHITTAGONG|SYLHET|LONDON|WASHINGTON|NEW\s+YORK)(?:\s*,\s*[A-Za-z0-9\s.]{2,15})?(?:\s*\((?:UNB|BSS|Reuters|AFP|AP|বাসস|ইউএনবি)\))?\s*[:\-–—]\s*)/i;
const SUMMARY_INFO_SIGNAL_REGEX = /(?:জানান|বলেন|জানিয়েছেন|ঘোষণা|সিদ্ধান্ত|অনুমোদন|নিহত|আহত|আটক|গ্রেপ্তার|উদ্ধার|অভিযোগ|দাবি|নির্দেশ|শুরু|বন্ধ|চালু|বৃদ্ধি|হ্রাস|বাজেট|মামলা|রায়|announced|confirmed|reported|said|approved|arrested|killed|injured|launched|decided)/i;
const TRUNCATED_FRAGMENT_REGEX = /(?:\(\s*\.{2,}|…|\.{3}|,\s*$|\(\s*[^\)]{0,25}$)/;

/**
 * Cleanly fits a single long sentence into `maxChars` at a clause/word boundary
 * without leaving dangling parentheses or mid-word cutoffs.
 */
const trimSentenceCleanly = (sentence: string, maxChars: number): string => {
    const cleaned = sentence.trim();
    if (cleaned.length <= maxChars) return cleaned;

    const slice = cleaned.slice(0, maxChars - 1);
    // Prefer a natural clause boundary (comma, semicolon, dash) in the back half
    const clauseIdx = Math.max(
        slice.lastIndexOf(','),
        slice.lastIndexOf(';'),
        slice.lastIndexOf('—'),
        slice.lastIndexOf('–')
    );
    let cut = clauseIdx >= Math.floor(maxChars * 0.55)
        ? slice.slice(0, clauseIdx)
        : slice.slice(0, Math.max(slice.lastIndexOf(' '), Math.floor(maxChars * 0.6)));

    // Strip unclosed opening parenthesis or trailing punctuation fragments
    cut = cut.replace(/\s*\([^)]*$/, '').replace(/[,;:\-–—\s]+$/, '').trim();
    return cut ? `${cut}…` : `${cleaned.slice(0, maxChars - 1).trim()}…`;
};

const ensureTerminalPunctuation = (sentence: string): string => {
    const trimmed = sentence.trim();
    if (!trimmed) return '';
    if (/[।.!?…]$/.test(trimmed)) return trimmed;
    const hasBangla = /[\u0980-\u09FF]/.test(trimmed);
    return trimmed + (hasBangla ? '।' : '.');
};

/**
 * Deterministic, sentence-bounded TextRank + journalistic-signal extractive summarizer.
 * Caps input length at MAX_SUMMARY_INPUT_CHARS and candidate sentences at MAX_SUMMARY_SENTENCES.
 * Always produces a crisp 1–2 sentence summary that fits within 2–3 card lines without mid-word cutoffs.
 */
export function generateExtractiveSummary(
    content: unknown,
    title: string = '',
    options: { maxChars?: number } = {}
): string {
    if (!content || typeof content !== 'string') return '';
    const maxChars = options.maxChars ?? MAX_CARD_SUMMARY_CHARS;

    const normalized = polishInlinePunctuation(
        normalizeBanglaText(stripHtmlTags(content))
            .replace(SUMMARY_LEADING_PREFIX_REGEX, '')
            .trim()
    ).trim();

    if (normalized.length < 50) return normalized;

    const boundedContent = normalized.slice(0, MAX_SUMMARY_INPUT_CHARS);

    const rawSentences = splitIntoSentences(boundedContent)
        .map((s) => s.replace(SUMMARY_LEADING_PREFIX_REGEX, '').trim())
        .filter((s) => s.length >= 22 && s.length < 520)
        .filter((s, idx, arr) => {
            const pos = idx === 0 || idx === arr.length - 1 ? 'edge' : 'middle';
            return !classifyTextBlock(s, { position: pos }).isBoilerplate;
        })
        .slice(0, MAX_SUMMARY_SENTENCES);

    // Prefer complete sentences over RSS-truncated tail fragments like "মঙ্গলবার (..."
    const completeSentences = rawSentences.filter(
        (s) => /[।.!?][”"’')\]]*$/.test(s) && !TRUNCATED_FRAGMENT_REGEX.test(s)
    );
    const sentences = completeSentences.length > 0 ? completeSentences : rawSentences;

    if (sentences.length === 0) {
        return trimSentenceCleanly(boundedContent, maxChars);
    }

    if (sentences.length === 1) {
        const only = ensureTerminalPunctuation(sentences[0]);
        return only.length <= HARD_MAX_CARD_SUMMARY_CHARS
            ? only
            : trimSentenceCleanly(only, maxChars);
    }

    const cleanWords = (text: string): string[] => (text || '')
        .replace(/[।\-,|!?"'`:;()[\]{}“”‘’]/g, ' ')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 1 && !STOP_WORDS.has(w));

    const sentenceWords = sentences.map((s) => new Set(cleanWords(s)));
    const titleWords = new Set(cleanWords(title));

    const scores: number[] = new Array(sentences.length).fill(1.0);

    for (let iter = 0; iter < 5; iter++) {
        const nextScores: number[] = new Array(sentences.length).fill(0.15);

        for (let i = 0; i < sentences.length; i++) {
            for (let j = 0; j < sentences.length; j++) {
                if (i === j) continue;

                const setI = sentenceWords[i];
                const setJ = sentenceWords[j];
                let intersection = 0;
                setI.forEach((w) => { if (setJ.has(w)) intersection++; });

                const union = setI.size + setJ.size - intersection;
                const similarity = union > 0 ? intersection / union : 0;

                if (similarity > 0) {
                    nextScores[i] += similarity * scores[j];
                }
            }
        }

        const max = Math.max(...nextScores, 1e-6);
        for (let i = 0; i < sentences.length; i++) scores[i] = nextScores[i] / max;
    }

    const finalRankings = sentences.map((s, idx) => {
        let score = scores[idx];

        let titleMatch = 0;
        sentenceWords[idx].forEach((w) => { if (titleWords.has(w)) titleMatch++; });
        score += (titleMatch / Math.max(1, titleWords.size)) * 0.45;

        // Lead & early-body bias (inverted pyramid journalism)
        if (idx === 0) score += 0.35;
        else if (idx === 1) score += 0.22;
        else if (idx === 2) score += 0.12;
        else if (idx === sentences.length - 1 && SUMMARY_INFO_SIGNAL_REGEX.test(s)) score += 0.08;

        // Information density: concrete numbers/stats and reporting/outcome verbs
        if (/[0-9০-৯]+/.test(s)) score += 0.14;
        if (SUMMARY_INFO_SIGNAL_REGEX.test(s)) score += 0.16;

        // Conciseness preference for card readability
        if (s.length >= 45 && s.length <= 145) score += 0.12;
        else if (s.length > 220) score -= 0.18;

        // Penalize sentences that merely echo the headline verbatim
        const words = Array.from(sentenceWords[idx]);
        const titleOverlapRatio = words.length > 0 ? titleMatch / words.length : 0;
        if (titleOverlapRatio > 0.72) score -= 0.55;

        return { text: ensureTerminalPunctuation(s), score, index: idx };
    });

    const topCandidates = [...finalRankings].sort((a, b) => b.score - a.score);
    const selected: typeof finalRankings = [];
    const seenWords = new Set<string>();
    let totalChars = 0;

    for (const cand of topCandidates) {
        if (selected.length >= 2) break;
        if (cand.score < 0.1) continue;

        const words = Array.from(sentenceWords[cand.index]);
        let overlap = 0;
        words.forEach((w) => { if (seenWords.has(w)) overlap++; });
        const overlapRatio = overlap / Math.max(1, words.length);

        if (selected.length === 0) {
            // If the #1 sentence is overly long, see if a nearly-as-good sentence fits cleanly
            if (cand.text.length > HARD_MAX_CARD_SUMMARY_CHARS) {
                const conciseAlt = topCandidates.find(
                    (alt) => alt.text.length <= maxChars && alt.score >= cand.score * 0.78
                );
                if (conciseAlt) {
                    selected.push(conciseAlt);
                    totalChars = conciseAlt.text.length;
                    sentenceWords[conciseAlt.index].forEach((w) => seenWords.add(w));
                    continue;
                }
            }
            selected.push(cand);
            totalChars = cand.text.length;
            words.forEach((w) => seenWords.add(w));
        } else if (overlapRatio < 0.42 && totalChars + 1 + cand.text.length <= HARD_MAX_CARD_SUMMARY_CHARS) {
            selected.push(cand);
            totalChars += 1 + cand.text.length;
            words.forEach((w) => seenWords.add(w));
        }
    }

    if (selected.length === 0) {
        return trimSentenceCleanly(ensureTerminalPunctuation(sentences[0]), maxChars);
    }

    const joined = selected
        .sort((a, b) => a.index - b.index)
        .map((s) => s.text)
        .join(' ');

    return joined.length <= HARD_MAX_CARD_SUMMARY_CHARS
        ? joined
        : trimSentenceCleanly(joined, maxChars);
}

/**
 * Generates an intelligent 1-2 sentence summary from content.
 * Uses native browser AI (Gemini Nano) if available (releasing the summarizer in finally),
 * otherwise falls back to the bounded deterministic extractive algorithm.
 */
export async function generateSummary(content: unknown, title: string = ''): Promise<string> {
    if (!content || typeof content !== 'string' || content.trim().length < 50) {
        return String(content || '').trim();
    }

    const boundedInput = content.trim().slice(0, MAX_SUMMARY_INPUT_CHARS);

    // 1. Try Native Browser AI (Gemini Nano) with cached capability check & guaranteed cleanup
    if (typeof window !== 'undefined' && window.ai?.summarizer) {
        let summarizer: NativeAiSummarizerInstance | null = null;
        try {
            if (cachedNativeCapability === null) {
                const capabilities = await window.ai.summarizer.capabilities();
                cachedNativeCapability = capabilities?.available !== 'no' ? 'available' : 'unavailable';
            }

            if (cachedNativeCapability === 'available') {
                summarizer = await window.ai.summarizer.create({
                    type: 'tl;dr',
                    format: 'plain-text',
                    length: 'short',
                    sharedContext: title ? `The article title is: ${title}` : ''
                });

                const summary = await summarizer.summarize(boundedInput.substring(0, 4000));
                if (summary && typeof summary === 'string' && summary.trim().length > 10) {
                    return summary.trim();
                }
            }
        } catch (e) {
            console.warn('[Summarizer] Native AI failed, falling back to extractive:', e);
        } finally {
            try {
                summarizer?.destroy?.();
            } catch {
                // ignore destroy errors
            }
        }
    }

    // 2. Deterministic bounded extractive fallback
    return generateExtractiveSummary(boundedInput, title);
}

const drainSummaryQueue = (concurrencyLimit: number): void => {
    while (activeSummaryWorkers < concurrencyLimit && summaryTaskQueue.length > 0) {
        const nextTask = summaryTaskQueue.shift();
        if (!nextTask) break;
        activeSummaryWorkers++;
        nextTask()
            .catch(() => {})
            .finally(() => {
                activeSummaryWorkers--;
                drainSummaryQueue(concurrencyLimit);
            });
    }
};

/**
 * Lazily generates and caches a summary for an article using a bounded concurrency queue.
 * Cache key includes stable article ID plus content/title version so refreshes reuse unchanged summaries.
 */
export function requestArticleSummary(
    article: Partial<NewsArticle> | null | undefined,
    options: RequestArticleSummaryOptions = {}
): Promise<string> {
    const {
        concurrency = SUMMARY_CONCURRENCY_LIMIT,
        summarizerFn = generateSummary
    } = options;

    if (!article) return Promise.resolve('');

    const content = article.content || article.shortContent || '';
    const title = article.title || '';
    if (!content || content.trim().length < 50) {
        return Promise.resolve('');
    }

    const articleId = article.id || article.link || 'anon';
    const contentHash = getSummaryContentHash(content, title);
    const cacheKey = getSummaryCacheKey(articleId, content, title);
    const cached = summaryCache.get(cacheKey);
    if (cached !== undefined) {
        return Promise.resolve(cached);
    }

    const inFlight = inFlightSummaries.get(cacheKey);
    if (inFlight) {
        return inFlight;
    }

    const promise: Promise<string> = (async () => {
        try {
            // Check persistent SQLite summary cache before queueing generation
            try {
                const persisted = await getSummaryFromDb(cacheKey);
                if (persisted && persisted.length > 0) {
                    setCachedSummary(cacheKey, persisted);
                    return persisted;
                }
            } catch (dbErr) {
                console.warn('Summary cache DB lookup failed:', dbErr);
            }

            return await new Promise<string>((resolve) => {
                summaryTaskQueue.push(async () => {
                    try {
                        const summary = await summarizerFn(content, title);
                        const normalized = typeof summary === 'string' ? summary.trim() : '';
                        if (normalized.length > 0) {
                            setCachedSummary(cacheKey, normalized);
                            try {
                                await saveSummaryToDb({
                                    cacheKey,
                                    articleId,
                                    contentHash,
                                    summary: normalized,
                                });
                            } catch (saveErr) {
                                console.warn('Failed to persist summary to SQLite:', saveErr);
                            }
                        }
                        resolve(normalized);
                    } catch {
                        // Do not persist empty summaries for failed generation
                        resolve('');
                    }
                });
                drainSummaryQueue(Math.max(1, concurrency));
            });
        } finally {
            inFlightSummaries.delete(cacheKey);
        }
    })();

    inFlightSummaries.set(cacheKey, promise);
    return promise;
}

export interface RequestFullArticleSummaryOptions {
    signal?: AbortSignal;
    concurrency?: number;
    scraperFn?: (url: string, sourceId?: string | null, opts?: { signal?: AbortSignal }) => Promise<{ content?: string; contentHtml?: string; image?: string | null; title?: string | null; publishedTime?: string | null } | null>;
    summarizerFn?: (content: string, title?: string) => Promise<string> | string;
}

const drainBgScrapeQueue = (concurrencyLimit: number): void => {
    while (activeBgScrapeWorkers < concurrencyLimit && bgScrapeQueue.length > 0) {
        const nextTask = bgScrapeQueue.shift();
        if (!nextTask) break;
        if (nextTask.signal?.aborted) {
            nextTask.cancel();
            continue;
        }
        activeBgScrapeWorkers++;
        nextTask.run()
            .catch(() => {})
            .finally(() => {
                activeBgScrapeWorkers--;
                drainBgScrapeQueue(concurrencyLimit);
            });
    }
};

/**
 * Generates, caches (memory + SQLite `full::<id>`), and broadcasts a whole-article summary
 * from already-available full article text (e.g. right after NewsModal scrapes an article).
 */
export async function summarizeAndCacheFullArticle(
    article: Partial<NewsArticle> | null | undefined,
    fullContent: string | null | undefined,
    options: { summarizerFn?: (content: string, title?: string) => Promise<string> | string } = {}
): Promise<string> {
    if (!article || !fullContent) return '';
    const cleaned = normalizeBanglaText(stripHtmlTags(fullContent));
    if (cleaned.length < 100) return '';

    const articleId = String(article.id || article.link || '');
    if (!articleId) return '';

    const title = article.title || '';
    const summarizerFn = options.summarizerFn || generateSummary;

    try {
        const raw = await summarizerFn(cleaned, title);
        const normalized = typeof raw === 'string' ? raw.trim() : '';
        if (!normalized) return '';

        setFullCachedSummary(articleId, normalized);
        notifyArticleSummary(articleId, normalized);

        try {
            await saveFullSummaryToDb({
                articleId,
                contentHash: getSummaryContentHash(cleaned, title),
                summary: normalized,
            });
        } catch {
            // Non-fatal persistence error
        }

        return normalized;
    } catch {
        return '';
    }
}

/**
 * Hybrid offline whole-article summary pipeline for visible NewsCards:
 * 1. Returns cached full-article summary immediately from memory or SQLite (`full::<id>`).
 * 2. If full article text is already in `article.content` or SQLite `articles` table, summarizes locally (0 network).
 * 3. Otherwise, queues a bounded low-concurrency background `scrapeArticle` (abortable if card unmounts),
 *    persists the scraped article to SQLite (making NewsModal instant too), caches the summary, and notifies cards.
 */
export function requestFullArticleSummary(
    article: Partial<NewsArticle> | null | undefined,
    options: RequestFullArticleSummaryOptions = {}
): Promise<string> {
    if (!article) return Promise.resolve('');

    const articleId = String(article.id || article.link || '');
    if (!articleId) return Promise.resolve('');

    const {
        signal,
        concurrency = BACKGROUND_SCRAPE_CONCURRENCY,
        scraperFn = scrapeArticle,
        summarizerFn = generateSummary,
    } = options;

    if (signal?.aborted) return Promise.resolve('');

    const memCached = fullSummaryCache.get(articleId);
    if (memCached) return Promise.resolve(memCached);

    const existing = inFlightFullSummaries.get(articleId);
    if (existing) return existing;

    const promise: Promise<string> = (async () => {
        try {
            // 1. Check SQLite persisted whole-article summary
            try {
                const dbSummary = await getFullSummaryFromDb(articleId);
                if (dbSummary && dbSummary.length > 0) {
                    setFullCachedSummary(articleId, dbSummary);
                    notifyArticleSummary(articleId, dbSummary);
                    return dbSummary;
                }
            } catch {
                // Continue if DB unavailable
            }

            if (signal?.aborted) return '';

            // 2. If article already carries substantial content, summarize directly with zero network
            const inlineText = normalizeBanglaText(stripHtmlTags(article.contentHtml || article.content || ''));
            if (inlineText.length >= FULL_SUMMARY_MIN_CONTENT_CHARS) {
                return await summarizeAndCacheFullArticle(article, inlineText, { summarizerFn });
            }

            // 3. Check if full content is already cached in SQLite `articles` table
            if (article.id) {
                try {
                    const cachedArt = await getArticleById(article.id);
                    const cachedText = normalizeBanglaText(
                        stripHtmlTags(cachedArt?.contentHtml || cachedArt?.content || '')
                    );
                    if (cachedText.length >= FULL_SUMMARY_MIN_CONTENT_CHARS) {
                        return await summarizeAndCacheFullArticle(article, cachedText, { summarizerFn });
                    }
                } catch {
                    // Continue to background scrape
                }
            }

            if (signal?.aborted) return '';

            // 4. Background scrape (only when online, URL available, and not previously failed this session)
            const link = article.link;
            if (!link || failedFullSummaryIds.has(articleId)) return '';
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return '';

            return await new Promise<string>((resolve) => {
                bgScrapeQueue.push({
                    signal,
                    cancel: () => resolve(''),
                    run: async () => {
                        if (signal?.aborted) {
                            resolve('');
                            return;
                        }
                        try {
                            const scraped = await scraperFn(link, article.sourceId, { signal });
                            if (!scraped) {
                                failedFullSummaryIds.add(articleId);
                                resolve('');
                                return;
                            }

                            const fullText = normalizeBanglaText(
                                stripHtmlTags(scraped.contentHtml || scraped.content || '')
                            );
                            if (fullText.length < 120) {
                                failedFullSummaryIds.add(articleId);
                                resolve('');
                                return;
                            }

                            // Guard against unrelated sidebar/SPA/redirect scrapes overwriting this card's summary
                            if (!isScrapedContentRelevantToTitle(article.title, fullText, scraped.title)) {
                                failedFullSummaryIds.add(articleId);
                                resolve('');
                                return;
                            }

                            const parsedPublishedDate =
                                (article.isDateUnknown || !article.pubDate) && scraped.publishedTime
                                    ? parsePublicationDate(scraped.publishedTime)
                                    : null;
                            const backfilledPubDate = parsedPublishedDate ? parsedPublishedDate.toISOString() : null;

                            // Persist scraped full content (and backfilled date) so opening NewsModal later is instant (0ms)
                            if (article.id) {
                                const sanitized = scraped.contentHtml
                                    ? sanitizeArticleHtmlResult(scraped.contentHtml)
                                    : null;
                                updateArticleFullContent(article.id, {
                                    content: scraped.content || fullText,
                                    contentHtml: sanitized?.ok ? sanitized.html : null,
                                    image: scraped.image || null,
                                    pubDate: backfilledPubDate,
                                }).catch(() => {});
                            }

                            if (backfilledPubDate) {
                                notifyArticleDate(articleId, backfilledPubDate);
                            }

                            const summary = await summarizeAndCacheFullArticle(article, fullText, { summarizerFn });
                            resolve(summary);
                        } catch (err) {
                            if ((err as { name?: string } | null)?.name !== 'AbortError') {
                                failedFullSummaryIds.add(articleId);
                            }
                            resolve('');
                        }
                    },
                });
                drainBgScrapeQueue(Math.max(1, concurrency));
            });
        } finally {
            inFlightFullSummaries.delete(articleId);
        }
    })();

    inFlightFullSummaries.set(articleId, promise);
    return promise;
}
