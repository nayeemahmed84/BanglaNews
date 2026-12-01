import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    generateSummary,
    generateExtractiveSummary,
    requestArticleSummary,
    clearSummaryCache,
    resetSummaryMemoryCache,
    MAX_SUMMARY_INPUT_CHARS,
    MAX_SUMMARY_SENTENCES,
} from './textAnalysis.js';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers.js';
import { countSummaryCacheEntries } from '../services/database/repositories/summaryCacheRepository.js';
import { upsertArticles, countCachedArticles } from '../services/database/repositories/articlesRepository.js';
import { addBookmark, getBookmarks } from '../services/database/repositories/bookmarksRepository.js';

describe('Lazy, bounded, SQLite-persisted summary generation (Action 5)', () => {
    beforeEach(async () => {
        resetSummaryMemoryCache();
        await setupTestDatabase();
    });

    afterEach(async () => {
        resetSummaryMemoryCache();
        await teardownTestDatabase();
        if (typeof window !== 'undefined' && 'ai' in window) {
            delete window.ai;
        }
    });

    it('persists summaries in SQLite by article ID and content/title hash and reuses them across memory reset', async () => {
        const summarizerFn = vi.fn(async (content: string) => `Summary: ${content.slice(0, 15)}`);
        const articleV1 = {
            id: 'art-1',
            title: 'শিরোনাম',
            content: 'বাংলাদেশে প্রযুক্তির উন্নয়ন দ্রুত গতিতে এগিয়ে চলেছে এবং নতুন নতুন উদ্যোগ গ্রহণ করা হচ্ছে।'
        };

        const first = await requestArticleSummary(articleV1, { summarizerFn });
        expect(summarizerFn).toHaveBeenCalledTimes(1);

        // Wipe in-memory cache: SQLite must still serve the cached summary without re-running summarizerFn
        resetSummaryMemoryCache();
        const second = await requestArticleSummary({ ...articleV1 }, { summarizerFn });
        expect(second).toBe(first);
        expect(summarizerFn).toHaveBeenCalledTimes(1);

        // Updated title must miss and generate a fresh summary
        const articleNewTitle = { ...articleV1, title: 'নতুন শিরোনাম' };
        await requestArticleSummary(articleNewTitle, { summarizerFn });
        expect(summarizerFn).toHaveBeenCalledTimes(2);

        // Updated content must miss and generate a fresh summary
        const articleV2 = {
            ...articleV1,
            content: 'পরিবর্তিত সংবাদ কন্টেন্ট যেখানে অর্থনীতি এবং নতুন বাজেটের বিস্তারিত আলোচনা করা হয়েছে।'
        };
        const third = await requestArticleSummary(articleV2, { summarizerFn });
        expect(third).not.toBe(first);
        expect(summarizerFn).toHaveBeenCalledTimes(3);
    });

    it('deduplicates simultaneous requests for the same article and bounds concurrency', async () => {
        let active = 0;
        let peak = 0;

        const summarizerFn = vi.fn(async (content: string) => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 20));
            active--;
            return `Done: ${content.slice(0, 10)}`;
        });

        const sameArticle = {
            id: 'dup-1',
            title: 'একই সংবাদ',
            content: 'এটি একটি দীর্ঘ সংবাদ অনুচ্ছেদ যা একই সময়ে একাধিকবার অনুরোধ করা হচ্ছে।'
        };

        const [d1, d2] = await Promise.all([
            requestArticleSummary(sameArticle, { concurrency: 2, summarizerFn }),
            requestArticleSummary(sameArticle, { concurrency: 2, summarizerFn }),
        ]);
        expect(d1).toBe(d2);
        expect(summarizerFn).toHaveBeenCalledTimes(1);

        const articles = Array.from({ length: 6 }, (_, i) => ({
            id: `art-${i}`,
            title: `Title ${i}`,
            content: `এটি একটি দীর্ঘ সংবাদ অনুচ্ছেদ নম্বর ${i} যা পর্যাপ্ত দৈর্ঘ্যের যাতে সারসংক্ষেপ তৈরি হয়।`
        }));

        const results = await Promise.all(
            articles.map((a) => requestArticleSummary(a, { concurrency: 2, summarizerFn }))
        );

        expect(results).toHaveLength(6);
        expect(peak).toBeLessThanOrEqual(2);
    });

    it('bounds very long input and completes within a practical budget', () => {
        const sentence = 'ঢাকায় আজ নতুন প্রযুক্তি সম্মেলন অনুষ্ঠিত হয়েছে যেখানে দেশি বিদেশি গবেষকরা অংশ নিয়েছেন। ';
        const hugeContent = sentence.repeat(1500); // > 120,000 chars

        expect(hugeContent.length).toBeGreaterThan(MAX_SUMMARY_INPUT_CHARS * 10);
        expect(MAX_SUMMARY_SENTENCES).toBeLessThanOrEqual(30);

        const start = performance.now();
        const summary = generateExtractiveSummary(hugeContent, 'প্রযুক্তি সম্মেলন');
        const elapsed = performance.now() - start;

        expect(summary.length).toBeGreaterThan(10);
        expect(elapsed).toBeLessThan(250);
    });

    it('releases native summarizer in finally even when summarize throws and falls back safely', async () => {
        const destroy = vi.fn();
        window.ai = {
            summarizer: {
                capabilities: vi.fn(async () => ({ available: 'readily' })),
                create: vi.fn(async () => ({
                    summarize: vi.fn(async () => {
                        throw new Error('Model error');
                    }),
                    destroy
                }))
            }
        };

        const text = 'বাংলাদেশের অর্থনীতিতে রপ্তানি আয় বেড়েছে। নতুন কর্মসংস্থান তৈরিতে শিল্প খাত গুরুত্বপূর্ণ ভূমিকা রাখছে।';
        const result = await generateSummary(text, 'অর্থনীতি');

        expect(destroy).toHaveBeenCalledTimes(1);
        expect(result.length).toBeGreaterThan(10);
    });

    it('resolves safely to empty string when summarizer fails and does not persist empty summary to SQLite', async () => {
        const failingSummarizer = vi.fn(async () => {
            throw new Error('boom');
        });
        const result = await requestArticleSummary(
            {
                id: 'fail-1',
                title: 'Test',
                content: 'এটি একটি পর্যাপ্ত দীর্ঘ কন্টেন্ট যা সারসংক্ষেপ জেনারেটরের জন্য পাস করা হয়েছে।'
            },
            { summarizerFn: failingSummarizer }
        );
        expect(result).toBe('');
        expect(await countSummaryCacheEntries()).toBe(0);
    });

    it('clearSummaryCache clears only summary_cache and preserves feed rows and bookmarks', async () => {
        await requestArticleSummary(
            {
                id: 'sum-1',
                title: 'Test',
                content: 'বাংলাদেশের অর্থনীতিতে রপ্তানি আয় বেড়েছে এবং নতুন কর্মসংস্থান তৈরিতে শিল্প খাত গুরুত্বপূর্ণ ভূমিকা রাখছে।'
            },
            { summarizerFn: async () => 'সংক্ষিপ্ত সারসংক্ষেপ' }
        );
        await upsertArticles([{ id: 'art-1', title: 'Keep me' }], { pruneStale: false });
        await addBookmark('art-1');

        expect(await countSummaryCacheEntries()).toBe(1);
        await clearSummaryCache();

        expect(await countSummaryCacheEntries()).toBe(0);
        expect(await countCachedArticles()).toBe(1);
        expect(await getBookmarks()).toEqual(['art-1']);
    });
});
