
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
    stripLeadingDecorativeSymbols,
    splitIntoSentences,
    classifyTextBlock,
    stripHtmlTags,
} from './articleCleaner.js';
import { scrapeArticle, isBodyRelevantToTitle, hasMultipleArticleBlocks } from '../services/articleScraper.js';
import { classifyCategorySemantic } from '../services/localAi/embeddingEngine.js';
import { extractTrendingEntities } from './banglaNer.js';
import { analyzeArticleIntelligence } from './feedIntelligence.js';
import { sanitizeArticleHtmlResult } from './sanitizeHtml.js';
import { parsePublicationDate } from './dateUtils.js';
import type { NewsArticle } from '../types';

export type Sentiment = 'positive' | 'negative' | 'neutral';

export interface NativeAiSummarizerInstance {
    summarize: (input: string) => Promise<string>;
    destroy?: () => void;
}

export interface NativeAiSummarizerFactory {
    capabilities?: () => Promise<{ available: string }>;
    availability?: () => Promise<string>;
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
        Summarizer?: NativeAiSummarizerFactory;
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

    // Use Bangla/English Named Entity Extraction (NER) for multi-word trending entities
    const entities = extractTrendingEntities(newsArray, limit);
    if (entities.length > 0) {
        return entities.map((e) => e.text);
    }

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
    const intel = analyzeArticleIntelligence(text);
    if (intel.sentiment !== 'neutral') {
        return intel.sentiment;
    }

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

    if (bestScore > 0) return bestCat;

    // Zero-shot multilingual semantic prototype fallback when keyword rules don't match
    const semantic = classifyCategorySemantic(t, 0.16);
    return semantic.category;
}

// Documented processing bounds for summary generation
export const MAX_SUMMARY_INPUT_CHARS = 8000;
export const MAX_SUMMARY_SENTENCES = 30;
export const SUMMARY_CONCURRENCY_LIMIT = 2;
export const FULL_SUMMARY_MIN_CONTENT_CHARS = 380;
export const MAX_CARD_SUMMARY_CHARS = 300;
export const HARD_MAX_CARD_SUMMARY_CHARS = 340;
export const BACKGROUND_SCRAPE_CONCURRENCY = 2;
const SUMMARY_ALGO_VERSION = 'v3';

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
    hashText(`${SUMMARY_ALGO_VERSION}::${title || ''}::${content || ''}`);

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

export const getCachedFullArticleSummary = (articleId: string | null | undefined): string => {
    if (!articleId) return '';
    const cached = fullSummaryCache.get(String(articleId));
    return cached ? stripLeadingDecorativeSymbols(cached) : '';
};

/**
 * Publishes an externally generated whole-article summary (e.g. from Local LLM or NewsModal AI Q&A)
 * into the in-memory cache, persistent SQLite `summary_cache`, and live NewsCard/ShareCard subscribers.
 */
export const publishFullArticleSummary = async (
    articleId: string | null | undefined,
    summary: string | null | undefined,
    options: { contentHash?: string; persist?: boolean } = {}
): Promise<string> => {
    const id = String(articleId || '').trim();
    const normalized = typeof summary === 'string' ? stripLeadingDecorativeSymbols(summary.trim()) : '';
    if (!id || normalized.length < 20) return '';

    setFullCachedSummary(id, normalized);
    notifyArticleSummary(id, normalized);

    if (options.persist !== false) {
        try {
            await saveFullSummaryToDb({
                articleId: id,
                contentHash: options.contentHash || '',
                summary: normalized,
            });
        } catch {
            // Non-fatal persistence error
        }
    }

    return normalized;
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
 * Verifies that a scraped article body actually relates to the card's headline,
 * preventing an unrelated sidebar/SPA/infinite-scroll/redirect article from being
 * persisted or shown under a different title.
 *
 * Importantly, checks the scraped BODY directly — never allowing the page's `<title>`
 * or `og:title` (`scrapedTitle`) to mask an unrelated body extracted from the same page.
 */
export const isScrapedContentRelevantToTitle = (
    articleTitle: string | null | undefined,
    scrapedBody: string | null | undefined,
    _scrapedTitle?: string | null
): boolean => {
    if (!articleTitle || !scrapedBody) return true;
    return isBodyRelevantToTitle(articleTitle, scrapedBody);
};

const SUMMARY_LEADING_PREFIX_REGEX = /^(?:(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|বিনোদন\s*প্রতিবেদক|ক্রীড়া\s*প্রতিবেদক|খেলা\s*ডেস্ক|বিনোদন\s*ডেস্ক|staff\s*correspondent|online\s*desk|entertainment\s*desk|sports\s*desk)\s*[:\-–—|]+\s*|(?:ঢাকা|চট্টগ্রাম|সিলেট|রাজশাহী|খুলনা|বরিশাল|রংপুর|ময়মনসিংহ|কুমিল্লা|গাজীপুর|নারায়ণগঞ্জ|কক্সবাজার|যশোর|বগুড়া|লন্ডন|ওয়াশিংটন|নিউইয়র্ক|নয়াদিল্লি|কলকাতা|DHAKA|CHATTOGRAM|CHITTAGONG|SYLHET|LONDON|WASHINGTON|NEW\s+YORK)(?:\s*,\s*[A-Za-z0-9\s.]{2,15})?(?:\s*\((?:UNB|BSS|Reuters|AFP|AP|বাসস|ইউএনবি)\))?\s*[:\-–—]\s*)/i;
const SUMMARY_INFO_SIGNAL_REGEX = /(?:জানান|বলেন|জানিয়েছেন|ঘোষণা|সিদ্ধান্ত|অনুমোদন|নিহত|আহত|আটক|গ্রেপ্তার|উদ্ধার|অভিযোগ|দাবি|নির্দেশ|শুরু|বন্ধ|চালু|বৃদ্ধি|হ্রাস|বাজেট|মামলা|রায়|পদক্ষেপ|সতর্ক|আহ্বান|লক্ষ্যমাত্রা|চুক্তি|উদ্বোধন|পুনরুদ্ধার|বাতিল|স্থগিত|announced|confirmed|reported|said|approved|arrested|killed|injured|launched|decided|ordered|warned|recovered|suspended)/i;
const SUMMARY_CAUSAL_SIGNAL_REGEX = /(?:কারণ|কারণে|কেননা|ফলে|যার\s+ফলে|এর\s+ফলে|প্রভাবে|প্রেক্ষিতে|মূলত|হতাশ|ক্ষোভ|ক্ষুব্ধ|দুঃখ|মন\s*খারাপ|মুছে|হারিয়ে|হ্যাক|ক্ষতিগ্রস্ত|সংকট|সমস্যা|চাপে|উদ্দেশ্যে|ব্যাখ্যা|অভিযোগ\s*করেন|দাবি\s*করেন|because|due\s+to|caused|resulted|following|amid|citing|explained|reason|impact|lost|deleted|hacked)/i;
const SUMMARY_OUTCOME_SIGNAL_REGEX = /(?:অবশেষে|ফলে|সিদ্ধান্ত|লক্ষ্যমাত্রা|আগামী|নির্দেশ|সতর্ক|আহ্বান|পদক্ষেপ|চালু|বন্ধ|সমাধান|প্রত্যাশা|আশঙ্কা|সম্ভাবনা|উদ্যোগ|eventually|expected|planned|will\s+begin|urged|advised|measures|outcome|impact|warned)/i;
const SUMMARY_META_FILLER_REGEX = /^(?:সম্প্রতি|গতকাল|আজ|রবিবার|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|শনিবার)?\s*(?:এক\s+)?(?:ফেসবুক\s*পোস্টে|স্ট্যাটাসে|ভিডিও\s*বার্তায়|সাক্ষাৎকারে|বিবৃতিতে|সংবাদ\s*সম্মেলনে)\s+(?:তিনি|তাঁরা|তারা)\s+(?:এ\s*কথা|এই\s*কথা|বিষয়টি|এসব\s*কথা|এমনটাই)\s+(?:জানান|বলেন|লেখেন|তুলে\s*ধরেন|প্রকাশ\s*করেন)[।.]?$|^(?:এ\s*নিয়ে|বিষয়টি\s*নিয়ে|ঘটনাটি\s*নিয়ে)\s+(?:সামাজিক\s*যোগাযোগমাধ্যমে|নেটদুনিয়ায়|সর্বত্র|দেশজুড়ে)\s+(?:ব্যাপক\s+)?(?:আলোচনা|সমালোচনা|তোলপাড়|বিতর্ক)\s+(?:চলছে|শুরু\s*হয়েছে|সৃষ্টি\s*হয়েছে)[।.]?$|^(?:নিচে|নিম্নে)\s+(?:তার|তাঁর|তাদের)\s+(?:পোস্টটি|বক্তব্য|বিবৃতি)\s+(?:তুলে\s*ধরা|দেওয়া)\s+হলো/i;
const SUMMARY_DANGLING_OPENER_REGEX = /^(?:তিনি\s+আরও|এছাড়াও?|এছাড়া\s+তিনি|তবে\s+তিনি|এরপর\s+তিনি|সেখানে\s+তিনি|এ\s+বিষয়ে\s+তিনি|এমনকি\s+তিনি|তখন\s+তিনি|ওদিকে|অন্যদিকে|পাশাপাশি\s+তিনি|he\s+also|she\s+also|they\s+also|moreover|furthermore|additionally|however,\s+(?:he|she|they|it))\b/i;
const TRUNCATED_FRAGMENT_REGEX = /(?:\(\s*\.{2,}|…|\.{3}|,\s*$|\(\s*[^\)]{0,25}$)/;

// Expanded journalistic & functional stopwords for semantic TF-IDF summary scoring
const SUMMARY_STOP_WORDS = new Set<string>([
    ...STOP_WORDS,
    'তিনি', 'তার', 'তাঁর', 'তাদের', 'তাঁদের', 'তারা', 'তাঁরা', 'নিজের', 'নিজে', 'নিজ',
    'আমাদের', 'আমার', 'আমি', 'আমরা', 'আপনার', 'আপনি', 'তোমার', 'এরপর', 'তবুও',
    'এছাড়াও', 'এছাড়া', 'আরও', 'আরো', 'বলেছেন', 'বলেছিলেন', 'জানিয়েছেন', 'জানা',
    'হয়েছে', 'হয়েছিল', 'হয়', 'হবে', 'করেছেন', 'রয়েছেন', 'থাকেন', 'দেখা', 'বলা',
    'একটি', 'একজন', 'সেটি', 'এটি', 'এটা', 'সেটা', 'যেটা', 'যাতে', 'যেন', 'তাই',
    'কিংবা', 'অর্থাৎ', 'মূলত', 'প্রায়', 'অবশ্য', 'ইতোমধ্যে', 'ইতিমধ্যে', 'সম্প্রতি',
    'বর্তমানে', 'উল্লেখ্য', 'সময়', 'সময়ে', 'কথা', 'জানিয়ে', 'বলে', 'করে', 'হয়ে',
    'থাকা', 'থেকে', 'নিয়ে', 'দিয়ে', 'পাওয়া', 'হওয়া', 'করা', 'থাকতে', 'হচ্ছে',
    'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'has', 'had',
    'was', 'were', 'are', 'been', 'will', 'would', 'could', 'should', 'their',
    'they', 'them', 'his', 'her', 'its', 'also', 'said', 'told', 'more', 'into',
    'over', 'after', 'about', 'which', 'while', 'where', 'when', 'what', 'who'
]);

// Common Bangla inflectional suffixes ordered longest-first for lightweight morphological stemming
const BANGLA_SUFFIXES = [
    'গুলোর', 'গুলির', 'গুলোকে', 'গুলিকে', 'গুলোতে', 'গুলিতে', 'দেরকে', 'টিকে', 'টাকে',
    'গুলোর', 'গুলো', 'গুলি', 'দের', 'টির', 'টার', 'খানা', 'খানি', 'ভাবে', 'সহ',
    'য়ের', 'য়ে', 'ের', 'কে', 'তে', 'টি', 'টা', 'র', 'ে', 'য়'
];

const stemSummaryToken = (raw: string): string => {
    const w = raw.trim().toLowerCase();
    if (w.length <= 3) return w;

    if (/[\u0980-\u09FF]/.test(w)) {
        for (const suffix of BANGLA_SUFFIXES) {
            if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
                return w.slice(0, -suffix.length);
            }
        }
        return w;
    }

    // Lightweight English stemmer for English BanglaNews portals (Daily Star, TBS, etc.)
    if (/^[a-z]+$/.test(w) && w.length >= 5) {
        if (w.endsWith('ies') && w.length > 5) return `${w.slice(0, -3)}y`;
        if (w.endsWith('ing') && w.length > 6) return w.slice(0, -3);
        if (w.endsWith('ed') && w.length > 5) return w.slice(0, -2);
        if (w.endsWith('es') && w.length > 5) return w.slice(0, -2);
        if (w.endsWith('s') && !w.endsWith('ss') && w.length > 4) return w.slice(0, -1);
    }
    return w;
};

const extractSemanticStems = (text: string): string[] => {
    const tokens = normalizeBanglaText(text || '')
        .replace(/[।\-,|!?"'`:;()[\]{}“”‘’—–/\\]/g, ' ')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 1 && !SUMMARY_STOP_WORDS.has(w));

    const stems: string[] = [];
    for (const token of tokens) {
        const stem = stemSummaryToken(token);
        if (stem.length > 1 && !SUMMARY_STOP_WORDS.has(stem)) {
            stems.push(stem);
        }
    }
    return stems;
};

const buildTfIdfVector = (stems: string[], idf: Map<string, number>): { vec: Map<string, number>; norm: number } => {
    const counts = new Map<string, number>();
    for (const stem of stems) {
        counts.set(stem, (counts.get(stem) ?? 0) + 1);
    }
    const vec = new Map<string, number>();
    let sumSq = 0;
    const total = Math.max(1, stems.length);
    for (const [stem, count] of counts.entries()) {
        const tf = 0.5 + 0.5 * (count / total);
        const weight = tf * (idf.get(stem) ?? 1.0);
        vec.set(stem, weight);
        sumSq += weight * weight;
    }
    return { vec, norm: Math.sqrt(sumSq) || 1 };
};

const cosineSim = (
    a: { vec: Map<string, number>; norm: number },
    b: { vec: Map<string, number>; norm: number }
): number => {
    if (a.vec.size === 0 || b.vec.size === 0) return 0;
    const [smaller, larger] = a.vec.size <= b.vec.size ? [a.vec, b.vec] : [b.vec, a.vec];
    let dot = 0;
    for (const [term, w] of smaller.entries()) {
        const other = larger.get(term);
        if (other !== undefined) {
            dot += w * other;
        }
    }
    return dot / (a.norm * b.norm);
};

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
 * Context-aware whole-article semantic summarizer (Bangla + English).
 * Combines morphological stemming, TF-IDF whole-document centroid similarity,
 * weighted TextRank, causal/outcome discourse signals, headline complementarity,
 * and coverage-aware Maximal Marginal Relevance (MMR) across the entire article
 * (opening, middle body, and conclusion) to convey the full gist in 1–3 crisp sentences.
 */
export function generateExtractiveSummary(
    content: unknown,
    title: string = '',
    options: { maxChars?: number; maxSentences?: number } = {}
): string {
    if (!content || typeof content !== 'string') return '';
    const maxChars = options.maxChars ?? MAX_CARD_SUMMARY_CHARS;
    const hardLimit = options.maxChars !== undefined
        ? Math.max(maxChars, Math.round(maxChars * 1.15))
        : Math.max(maxChars, HARD_MAX_CARD_SUMMARY_CHARS);
    const maxSelectedSentences = options.maxSentences ?? 3;

    const normalized = stripLeadingDecorativeSymbols(
        polishInlinePunctuation(
            normalizeBanglaText(stripHtmlTags(content))
                .replace(SUMMARY_LEADING_PREFIX_REGEX, '')
                .trim()
        )
    ).trim();

    if (normalized.length < 50) return normalized;

    const boundedContent = normalized.slice(0, MAX_SUMMARY_INPUT_CHARS);

    const filteredSentences = splitIntoSentences(boundedContent)
        .map((s) => stripLeadingDecorativeSymbols(s.replace(SUMMARY_LEADING_PREFIX_REGEX, '')).trim())
        .filter((s) => s.length >= 22 && s.length < 520)
        .filter((s, idx, arr) => {
            const pos = idx === 0 || idx === arr.length - 1 ? 'edge' : 'middle';
            return !classifyTextBlock(s, { position: pos }).isBoilerplate;
        });

    // Preserve both opening/body AND conclusion on very long articles
    const rawSentences =
        filteredSentences.length > MAX_SUMMARY_SENTENCES
            ? [
                  ...filteredSentences.slice(0, MAX_SUMMARY_SENTENCES - 6),
                  ...filteredSentences.slice(-6)
              ]
            : filteredSentences;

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
        return only.length <= hardLimit
            ? only
            : trimSentenceCleanly(only, maxChars);
    }

    const n = sentences.length;
    const sentenceStems = sentences.map((s) => extractSemanticStems(s));
    const sentenceStemSets = sentenceStems.map((stems) => new Set(stems));
    const titleStemSet = new Set(extractSemanticStems(title));

    // 1. Compute smoothed IDF across all sentences to identify what truly defines this story
    const docFreq = new Map<string, number>();
    const totalTermFreq = new Map<string, number>();
    for (let i = 0; i < n; i++) {
        for (const stem of sentenceStems[i]) {
            totalTermFreq.set(stem, (totalTermFreq.get(stem) ?? 0) + 1);
        }
        sentenceStemSets[i].forEach((stem) => {
            docFreq.set(stem, (docFreq.get(stem) ?? 0) + 1);
        });
    }

    const idf = new Map<string, number>();
    docFreq.forEach((df, stem) => {
        idf.set(stem, Math.log((n + 1) / (df + 1)) + 1);
    });

    // 2. Build TF-IDF vectors for every sentence and the whole-article topic centroid
    const sentenceVectors = sentenceStems.map((stems) => buildTfIdfVector(stems, idf));

    const centroidVec = new Map<string, number>();
    let centroidSumSq = 0;
    totalTermFreq.forEach((tf, stem) => {
        const df = docFreq.get(stem) ?? 1;
        // Core story concepts appear in >=2 sentences or in the title
        const crossSentenceBoost = df >= 2 ? 1.35 : titleStemSet.has(stem) ? 1.2 : 0.85;
        const w = (1 + Math.log(tf)) * (idf.get(stem) ?? 1.0) * crossSentenceBoost;
        centroidVec.set(stem, w);
        centroidSumSq += w * w;
    });
    const centroid = { vec: centroidVec, norm: Math.sqrt(centroidSumSq) || 1 };

    // Top salient concepts representing the backbone of the whole article
    const salientConcepts = new Set(
        Array.from(centroidVec.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, Math.min(18, Math.max(8, Math.ceil(centroidVec.size * 0.35))))
            .map(([stem]) => stem)
    );

    // 3. Pairwise TF-IDF cosine similarity matrix + weighted TextRank
    const simMatrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const sim = cosineSim(sentenceVectors[i], sentenceVectors[j]);
            simMatrix[i][j] = sim;
            simMatrix[j][i] = sim;
        }
    }

    const textRank: number[] = new Array(n).fill(1.0);
    for (let iter = 0; iter < 5; iter++) {
        const nextScores: number[] = new Array(n).fill(0.15);
        for (let i = 0; i < n; i++) {
            let sum = 0;
            for (let j = 0; j < n; j++) {
                if (i !== j && simMatrix[i][j] > 0.04) {
                    sum += simMatrix[i][j] * textRank[j];
                }
            }
            nextScores[i] += 0.85 * sum;
        }
        const max = Math.max(...nextScores, 1e-6);
        for (let i = 0; i < n; i++) textRank[i] = nextScores[i] / max;
    }

    // 4. Multi-faceted contextual scoring across the whole article
    const candidates = sentences.map((s, idx) => {
        const stemSet = sentenceStemSets[idx];
        const centroidSim = cosineSim(sentenceVectors[idx], centroid);

        // Blend whole-article centroid relevance with TextRank centrality
        let score = centroidSim * 0.58 + textRank[idx] * 0.42;

        // Headline complementarity: reward connecting to the headline while adding NEW details,
        // and strongly penalize sentences that merely repeat the headline
        let titleMatch = 0;
        stemSet.forEach((w) => {
            if (titleStemSet.has(w)) titleMatch++;
        });
        const titleCoverage = titleStemSet.size > 0 ? titleMatch / titleStemSet.size : 0;
        const sentEchoRatio = stemSet.size > 0 ? titleMatch / stemSet.size : 0;

        if (titleStemSet.size > 0) {
            if (sentEchoRatio > 0.72) {
                score -= 0.62;
            } else if (titleCoverage > 0 && sentEchoRatio <= 0.55) {
                score += Math.min(0.32, titleCoverage * 0.38);
            } else if (titleCoverage > 0) {
                score += 0.12;
            }
        }

        // Balanced narrative position: gentle lead anchor + conclusion/outcome awareness
        const relPos = n > 1 ? idx / (n - 1) : 0;
        if (idx === 0) score += 0.18;
        else if (idx === 1) score += 0.11;
        else if (relPos >= 0.72 && (SUMMARY_OUTCOME_SIGNAL_REGEX.test(s) || SUMMARY_CAUSAL_SIGNAL_REGEX.test(s))) {
            score += 0.14;
        }

        // Causal/explanatory ("why"), outcome ("what next"), and concrete-fact signals
        if (SUMMARY_CAUSAL_SIGNAL_REGEX.test(s)) score += 0.22;
        if (SUMMARY_INFO_SIGNAL_REGEX.test(s)) score += 0.14;
        if (/[0-9০-৯]+/.test(s)) score += 0.14;
        if (/[“”‘’"']/.test(s) && s.length >= 45 && s.length <= 185) score += 0.08;

        // Penalize meta-filler intros & dangling pronoun openers
        const isMetaFiller = SUMMARY_META_FILLER_REGEX.test(s);
        const isDangling = SUMMARY_DANGLING_OPENER_REGEX.test(s);
        if (isMetaFiller) score -= 0.55;
        if (isDangling) score -= 0.16;

        // Readability & conciseness preference
        if (s.length >= 45 && s.length <= 145) score += 0.12;
        else if (s.length > 220) score -= 0.2;

        // Divide article into 3 narrative zones (opening / body / conclusion) for whole-story coverage
        const zone = relPos < 0.34 ? 0 : relPos < 0.7 ? 1 : 2;

        return {
            text: ensureTerminalPunctuation(s),
            score,
            index: idx,
            zone,
            isDangling,
            isMetaFiller,
        };
    });

    // 5. Coverage-aware Maximal Marginal Relevance (MMR) selection
    const selected: typeof candidates = [];
    const selectedIndices = new Set<number>();
    const coveredSalient = new Set<string>();
    const coveredZones = new Set<number>();
    let totalChars = 0;

    // Pick the best self-contained anchor sentence first
    const sortedByBase = [...candidates].sort((a, b) => b.score - a.score);
    const pickAnchor = (): (typeof candidates)[number] | undefined => {
        const strongNonDangling = sortedByBase.find(
            (c) => !c.isMetaFiller && !c.isDangling && c.text.length <= hardLimit
        );
        if (strongNonDangling && strongNonDangling.score >= sortedByBase[0].score * 0.72) {
            return strongNonDangling;
        }
        const fitBest = sortedByBase.find((c) => !c.isMetaFiller && c.text.length <= hardLimit);
        if (fitBest && fitBest.score >= sortedByBase[0].score * 0.72) {
            return fitBest;
        }
        return sortedByBase[0];
    };

    const anchor = pickAnchor();
    if (anchor) {
        selected.push(anchor);
        selectedIndices.add(anchor.index);
        coveredZones.add(anchor.zone);
        totalChars = anchor.text.length;
        sentenceStemSets[anchor.index].forEach((stem) => {
            if (salientConcepts.has(stem)) coveredSalient.add(stem);
        });
    }

    // Iteratively add up to `maxSelectedSentences` complementary sentences that cover new story facets
    while (selected.length < maxSelectedSentences) {
        let bestCand: (typeof candidates)[number] | null = null;
        let bestMmr = -Infinity;

        for (const cand of candidates) {
            if (selectedIndices.has(cand.index)) continue;
            if (cand.isMetaFiller || cand.score < 0.1) continue;
            if (totalChars + 1 + cand.text.length > hardLimit) continue;

            // Max cosine similarity to already-selected sentences (redundancy guard)
            let maxSim = 0;
            for (const sel of selected) {
                const sim = simMatrix[cand.index][sel.index];
                if (sim > maxSim) maxSim = sim;
            }
            if (maxSim > 0.48) continue;

            // Fraction of uncovered salient document concepts that this sentence introduces
            let newlyCovered = 0;
            sentenceStemSets[cand.index].forEach((stem) => {
                if (salientConcepts.has(stem) && !coveredSalient.has(stem)) {
                    newlyCovered++;
                }
            });
            const coverageGain = salientConcepts.size > 0
                ? newlyCovered / Math.max(1, Math.min(6, salientConcepts.size - coveredSalient.size))
                : 0;

            const zoneDiversityBonus = coveredZones.has(cand.zone) ? 0 : 0.11;
            const mmr = 0.62 * cand.score + 0.38 * Math.min(1, coverageGain) - 0.55 * maxSim + zoneDiversityBonus;

            if (mmr > bestMmr) {
                bestMmr = mmr;
                bestCand = cand;
            }
        }

        if (!bestCand || bestMmr < 0.12) break;

        selected.push(bestCand);
        selectedIndices.add(bestCand.index);
        coveredZones.add(bestCand.zone);
        totalChars += 1 + bestCand.text.length;
        sentenceStemSets[bestCand.index].forEach((stem) => {
            if (salientConcepts.has(stem)) coveredSalient.add(stem);
        });
    }

    if (selected.length === 0) {
        return trimSentenceCleanly(ensureTerminalPunctuation(sentences[0]), maxChars);
    }

    const joined = selected
        .sort((a, b) => a.index - b.index)
        .map((s) => s.text)
        .join(' ');

    return joined.length <= hardLimit
        ? joined
        : trimSentenceCleanly(joined, maxChars);
}

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Summary operation timed out')), timeoutMs);
        promise.then(
            (val) => {
                clearTimeout(timer);
                resolve(val);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });

/**
 * Generates an intelligent 1–3 sentence summary capturing the full news gist.
 * Tries Native Browser AI (Chrome Built-in Summarizer / Gemini Nano) ONLY when immediately ready
 * (never triggering multi-GB background downloads) with strict timeouts and language guards,
 * otherwise uses our Bangla+English whole-article semantic TF-IDF + Centroid + TextRank + MMR engine.
 */
export async function generateSummary(content: unknown, title: string = ''): Promise<string> {
    if (!content || typeof content !== 'string' || content.trim().length < 50) {
        return String(content || '').trim();
    }

    const boundedInput = content.trim().slice(0, MAX_SUMMARY_INPUT_CHARS);
    const inputIsBangla = /[\u0980-\u09FF]/.test(boundedInput);

    // 1. Try Native Browser AI (standard `window.Summarizer` or legacy `window.ai.summarizer`)
    const nativeFactory =
        typeof window !== 'undefined'
            ? (window.Summarizer || window.ai?.summarizer || null)
            : null;

    if (nativeFactory) {
        let summarizer: NativeAiSummarizerInstance | null = null;
        try {
            if (cachedNativeCapability === null) {
                if (typeof nativeFactory.availability === 'function') {
                    const status = await withTimeout(nativeFactory.availability(), 1500);
                    // Only use when already downloaded/ready; 'downloadable'/'downloading' can hang indefinitely
                    cachedNativeCapability = status === 'available' || status === 'readily'
                        ? 'available'
                        : 'unavailable';
                } else if (typeof nativeFactory.capabilities === 'function') {
                    const capabilities = await withTimeout(nativeFactory.capabilities(), 1500);
                    cachedNativeCapability = capabilities?.available === 'readily' || capabilities?.available === 'available'
                        ? 'available'
                        : 'unavailable';
                } else {
                    cachedNativeCapability = 'unavailable';
                }
            }

            if (cachedNativeCapability === 'available') {
                const langHint = inputIsBangla
                    ? 'Write the summary in natural Bangla (বাংলা).'
                    : 'Write the summary in concise English.';
                const contextParts = [
                    'Summarize the core gist of the entire news article (what happened, why, and the main outcome) in 2 concise sentences without repeating the headline.',
                    langHint,
                    title ? `Headline: ${title}` : ''
                ].filter(Boolean);

                summarizer = await withTimeout(
                    nativeFactory.create({
                        type: 'tldr',
                        format: 'plain-text',
                        length: 'short',
                        sharedContext: contextParts.join(' ')
                    }),
                    2000
                );

                const summary = await withTimeout(
                    summarizer.summarize(boundedInput.substring(0, 4500)),
                    3500
                );
                if (summary && typeof summary === 'string') {
                    const cleanedAi = stripLeadingDecorativeSymbols(
                        polishInlinePunctuation(normalizeBanglaText(summary))
                    ).trim();
                    const aiHasBangla = /[\u0980-\u09FF]/.test(cleanedAi);
                    // Reject cross-language drift (e.g. English Nano output on a Bangla article)
                    if (cleanedAi.length > 20 && (!inputIsBangla || aiHasBangla)) {
                        return cleanedAi.length <= HARD_MAX_CARD_SUMMARY_CHARS
                            ? ensureTerminalPunctuation(cleanedAi)
                            : trimSentenceCleanly(cleanedAi, MAX_CARD_SUMMARY_CHARS);
                    }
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

    // 2. Context-aware deterministic whole-article semantic summarizer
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

    const content = article.content || article.contentHtml || article.shortContent || '';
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
                    const sanitized = stripLeadingDecorativeSymbols(persisted);
                    if (sanitized.length > 0) {
                        setCachedSummary(cacheKey, sanitized);
                        return sanitized;
                    }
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
    priority?: boolean;
    scraperFn?: (url: string, sourceId?: string | null, opts?: { signal?: AbortSignal; expectedTitle?: string | null }) => Promise<{ content?: string; contentHtml?: string; image?: string | null; title?: string | null; publishedTime?: string | null } | null>;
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
    const contentHash = getSummaryContentHash(cleaned, title);
    const summarizerFn = options.summarizerFn || generateSummary;

    try {
        // Reuse any cached Local LLM whole-article summary before falling back to extractive
        if (!options.summarizerFn) {
            try {
                const { getAiCacheEntry } = await import('../services/database/repositories/aiRepository.js');
                const aiCacheKey = `whole_summary::card::card::${articleId}::${contentHash}`;
                const cachedAi = await getAiCacheEntry<{ summary?: string }>(aiCacheKey);
                if (cachedAi?.payload?.summary) {
                    const cachedSummary = stripLeadingDecorativeSymbols(cachedAi.payload.summary.trim());
                    if (cachedSummary) {
                        setFullCachedSummary(articleId, cachedSummary);
                        notifyArticleSummary(articleId, cachedSummary);
                        return cachedSummary;
                    }
                }
            } catch {
                // Non-fatal cache lookup error
            }
        }

        const raw = await summarizerFn(cleaned, title);
        const normalized = typeof raw === 'string' ? stripLeadingDecorativeSymbols(raw.trim()) : '';
        if (!normalized) return '';

        setFullCachedSummary(articleId, normalized);
        notifyArticleSummary(articleId, normalized);

        try {
            await saveFullSummaryToDb({
                articleId,
                contentHash,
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
        priority = false,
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
                    const sanitizedDbSummary = stripLeadingDecorativeSymbols(dbSummary);
                    if (sanitizedDbSummary.length > 0) {
                        setFullCachedSummary(articleId, sanitizedDbSummary);
                        notifyArticleSummary(articleId, sanitizedDbSummary);
                        return sanitizedDbSummary;
                    }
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
                    if (
                        cachedText.length >= FULL_SUMMARY_MIN_CONTENT_CHARS &&
                        !hasMultipleArticleBlocks(cachedArt?.contentHtml) &&
                        isScrapedContentRelevantToTitle(article.title, cachedText)
                    ) {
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
                const task = {
                    signal,
                    cancel: () => resolve(''),
                    run: async () => {
                        if (signal?.aborted) {
                            resolve('');
                            return;
                        }
                        try {
                            const scraped = await scraperFn(link, article.sourceId, {
                                signal,
                                expectedTitle: article.title,
                            });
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

                            // Guard against unrelated sidebar/SPA/redirect/multi-article scrapes overwriting this card's summary
                            if (
                                hasMultipleArticleBlocks(scraped.contentHtml) ||
                                !isScrapedContentRelevantToTitle(article.title, fullText, scraped.title)
                            ) {
                                failedFullSummaryIds.add(articleId);
                                resolve('');
                                return;
                            }

                            const parsedPublishedDate =
                                (article.isDateUnknown || !article.pubDate) && scraped.publishedTime
                                    ? parsePublicationDate(scraped.publishedTime)
                                    : null;
                            const backfilledPubDate = parsedPublishedDate ? parsedPublishedDate.toISOString() : null;

                            // Persist scraped full content (and backfilled date) so opening NewsModal / ShareCard immediately sees full text
                            if (article.id) {
                                const sanitized = scraped.contentHtml
                                    ? sanitizeArticleHtmlResult(scraped.contentHtml)
                                    : null;
                                await updateArticleFullContent(article.id, {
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
                };
                if (priority) {
                    bgScrapeQueue.unshift(task);
                } else {
                    bgScrapeQueue.push(task);
                }
                drainBgScrapeQueue(Math.max(1, concurrency));
            });
        } finally {
            inFlightFullSummaries.delete(articleId);
        }
    })();

    inFlightFullSummaries.set(articleId, promise);
    return promise;
}
