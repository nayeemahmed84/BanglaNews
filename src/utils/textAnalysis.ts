
import {
    SUMMARY_CACHE_MAX_ENTRIES,
    getSummaryFromDb,
    saveSummaryToDb,
    clearSummaryCacheInDb,
} from '../services/database/repositories/summaryCacheRepository.js';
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

const summaryCache = new Map<string, string>();
const inFlightSummaries = new Map<string, Promise<string>>();
let activeSummaryWorkers = 0;
const summaryTaskQueue: Array<() => Promise<void>> = [];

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
    inFlightSummaries.clear();
    cachedNativeCapability = null;
};

export const clearSummaryCache = async (): Promise<void> => {
    resetSummaryMemoryCache();
    await clearSummaryCacheInDb();
};

const setCachedSummary = (key: string, value: string): void => {
    if (summaryCache.size >= SUMMARY_CACHE_MAX_ENTRIES) {
        const oldestKey = summaryCache.keys().next().value;
        if (oldestKey !== undefined) summaryCache.delete(oldestKey);
    }
    summaryCache.set(key, value);
};

/**
 * Deterministic, bounded TextRank-lite extractive summarizer.
 * Caps input length at MAX_SUMMARY_INPUT_CHARS and candidate sentences at MAX_SUMMARY_SENTENCES.
 */
export function generateExtractiveSummary(content: unknown, title: string = ''): string {
    if (!content || typeof content !== 'string') return '';
    const trimmed = content.trim();
    if (trimmed.length < 50) return trimmed;

    const boundedContent = trimmed.slice(0, MAX_SUMMARY_INPUT_CHARS);

    const sentences = boundedContent
        .split(/[।.!?]/)
        .map(s => s.trim())
        .filter(s => s.length > 25 && s.length < 500)
        .slice(0, MAX_SUMMARY_SENTENCES);

    if (sentences.length <= 1) {
        return sentences[0] || (boundedContent.length > 150 ? boundedContent.substring(0, 150).trim() + '...' : boundedContent);
    }

    const cleanWords = (text: string): string[] => (text || '')
        .replace(/[।\-,|!?"'`:;()[\]{}]/g, ' ')
        .toLowerCase()
        .split(/\s+/)
        .filter(w => w.length > 1 && !STOP_WORDS.has(w));

    const sentenceWords = sentences.map(s => new Set(cleanWords(s)));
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
                setI.forEach(w => { if (setJ.has(w)) intersection++; });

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
        sentenceWords[idx].forEach(w => { if (titleWords.has(w)) titleMatch++; });
        score += (titleMatch / Math.max(1, titleWords.size)) * 0.5;

        if (idx < 3) score += (0.3 - (idx * 0.1));

        const words = Array.from(sentenceWords[idx]);
        const titleOverlapRatio = words.length > 0 ? titleMatch / words.length : 0;
        if (titleOverlapRatio > 0.7) score -= 0.5;

        return { text: s, score, index: idx };
    });

    const topCandidates = finalRankings.sort((a, b) => b.score - a.score);
    const selected: typeof finalRankings = [];
    const seenWords = new Set<string>();

    for (const cand of topCandidates) {
        if (selected.length >= 2) break;
        if (cand.score < 0.1) continue;

        let overlap = 0;
        const words = Array.from(sentenceWords[cand.index]);
        words.forEach(w => { if (seenWords.has(w)) overlap++; });

        if (selected.length === 0 || (overlap / Math.max(1, words.length)) < 0.4) {
            selected.push(cand);
            words.forEach(w => seenWords.add(w));
        }
    }

    if (selected.length === 0) {
        return sentences[0] + '।';
    }

    return selected
        .sort((a, b) => a.index - b.index)
        .map(s => s.text)
        .join('। ') + '।';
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
