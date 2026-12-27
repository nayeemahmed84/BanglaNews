import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    generateSummary,
    generateExtractiveSummary,
    requestArticleSummary,
    requestFullArticleSummary,
    summarizeAndCacheFullArticle,
    subscribeArticleSummary,
    subscribeArticleDate,
    isScrapedContentRelevantToTitle,
    clearSummaryCache,
    resetSummaryMemoryCache,
    MAX_SUMMARY_INPUT_CHARS,
    MAX_SUMMARY_SENTENCES,
    HARD_MAX_CARD_SUMMARY_CHARS,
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
        if (typeof window !== 'undefined' && 'Summarizer' in window) {
            delete window.Summarizer;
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

    it('drops RSS-truncated tail fragments like "মঙ্গলবার (...", strips datelines, and stays within card char budget', () => {
        const rssSnippet = 'ঢাকা: ভোলার লালমোহনে বিএনপির কার্যালয়ে ভাঙচুর করে আসবাবপত্র, প্রধানমন্ত্রী ও স্পিকারের ছবি পার্শ্ববর্তী খালে ফেলে দেওয়া হয়েছে। মঙ্গলবার (২ ডিসেম্বর...';
        const summary = generateExtractiveSummary(rssSnippet, 'লালমোহনে বিএনপির কার্যালয়ে ভাঙচুর');

        expect(summary).toContain('ভোলার লালমোহনে বিএনপির কার্যালয়ে ভাঙচুর');
        expect(summary).not.toContain('মঙ্গলবার (');
        expect(summary).not.toMatch(/^ঢাকা:/);
        expect(summary.length).toBeLessThanOrEqual(HARD_MAX_CARD_SUMMARY_CHARS);
        expect(summary.endsWith('।')).toBe(true);

        const enArticle = 'DHAKA, Dec 2 (UNB) – The central bank announced a 50 basis point rate cut today to boost investment. Economists said the move could lower borrowing costs for small businesses within three months. Officials also noted inflation eased for the fourth consecutive month.';
        const enSummary = generateExtractiveSummary(enArticle, 'Central bank cuts rates');
        expect(enSummary).not.toMatch(/^DHAKA/);
        expect(enSummary.endsWith('.')).toBe(true);
        expect(enSummary.length).toBeLessThanOrEqual(HARD_MAX_CARD_SUMMARY_CHARS);
    });

    it('syncs whole-article summary from NewsModal to live NewsCard subscribers and SQLite cache', async () => {
        const received: string[] = [];
        const unsub = subscribeArticleSummary('sync-1', (s) => received.push(s));

        const fullBody = [
            'রাজধানীর যানজট নিরসনে নতুন মেট্রোরেল রুটের অনুমোদন দিয়েছে সরকার।',
            'মঙ্গলবার একনেক বৈঠকে ১৫ হাজার কোটি টাকার এই প্রকল্প চূড়ান্ত অনুমোদন পায় বলে পরিকল্পনা মন্ত্রণালয় জানিয়েছে।',
            'আগামী জানুয়ারি থেকে সম্ভাব্যতা যাচাই ও ভূমি অধিগ্রহণের কাজ শুরু হবে এবং তিন বছরের মধ্যে নির্মাণ শেষ করার লক্ষ্যমাত্রা নির্ধারণ করা হয়েছে।',
        ].join(' ');

        const summary = await summarizeAndCacheFullArticle(
            { id: 'sync-1', title: 'নতুন মেট্রোরেল রুট অনুমোদন' },
            fullBody
        );

        unsub();

        expect(summary.length).toBeGreaterThan(30);
        expect(summary.length).toBeLessThanOrEqual(HARD_MAX_CARD_SUMMARY_CHARS);
        expect(received).toEqual([summary]);

        // After wiping memory cache, requestFullArticleSummary must return the persisted SQLite summary with zero scrape calls
        resetSummaryMemoryCache();
        const scraperFn = vi.fn();
        const reloaded = await requestFullArticleSummary(
            { id: 'sync-1', title: 'নতুন মেট্রোরেল রুট অনুমোদন', link: 'https://example.com/metro', content: 'Short RSS teaser' },
            { scraperFn }
        );
        expect(reloaded).toBe(summary);
        expect(scraperFn).not.toHaveBeenCalled();
    });

    it('lazily scrapes short RSS articles in the background, caches full summary, and notifies cards', async () => {
        const scrapedBody = [
            'সিলেটে চা উৎপাদনে চলতি মৌসুমে নতুন রেকর্ড গড়েছে বাগান মালিকরা।',
            'বাংলাদেশ চা বোর্ডের তথ্য অনুযায়ী এ বছর উৎপাদন ১০ কোটি কেজি ছাড়িয়েছে যা গত দশ বছরের মধ্যে সর্বোচ্চ।',
            'অনুকূল আবহাওয়া এবং আধুনিক সেচ ব্যবস্থার কারণে ফলন ২০ শতাংশ বৃদ্ধি পেয়েছে বলে সংশ্লিষ্টরা জানান।',
        ].join(' ');

        const scraperFn = vi.fn(async () => ({
            content: scrapedBody,
            contentHtml: `<p>${scrapedBody}</p>`,
            image: null,
        }));

        const notified: string[] = [];
        const unsub = subscribeArticleSummary('bg-1', (s) => notified.push(s));

        const summary = await requestFullArticleSummary(
            {
                id: 'bg-1',
                title: 'সিলেটে চা উৎপাদনে রেকর্ড',
                link: 'https://example.com/tea-record',
                sourceId: 'test-src',
                content: 'সিলেটে চা উৎপাদনে রেকর্ড...',
            },
            { scraperFn }
        );

        unsub();

        expect(scraperFn).toHaveBeenCalledTimes(1);
        expect(summary).toContain('চা');
        expect(summary.length).toBeLessThanOrEqual(HARD_MAX_CARD_SUMMARY_CHARS);
        expect(notified).toEqual([summary]);
    });

    it('rejects mismatched background-scraped body and backfills unknown pubDate on valid scrape', async () => {
        const unrelatedBody = 'পিলখানা হত্যাকাণ্ডের দ্রুত বিচারের দাবিতে বগুড়ায় মানববন্ধন অনুষ্ঠিত হয়েছে। পিলখানায় বিডিআর হত্যাকাণ্ডের সুষ্ঠু, নিরপেক্ষ ও দ্রুত বিচারের দাবিতে বক্তারা অবিলম্বে তদন্ত প্রতিবেদন প্রকাশের দাবি জানান।';
        expect(
            isScrapedContentRelevantToTitle(
                'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                unrelatedBody
            )
        ).toBe(false);

        const mismatchedScraper = vi.fn(async () => ({
            content: unrelatedBody,
            contentHtml: `<p>${unrelatedBody}</p>`,
            image: null,
            publishedTime: '2026-12-03T06:30:00Z',
        }));

        const rejectedSummary = await requestFullArticleSummary(
            {
                id: 'mismatch-1',
                title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99111',
                sourceId: 'kaler-kantho',
                content: 'বিস্তারিত দেখতে ক্লিক করুন...',
                isDateUnknown: true,
            },
            { scraperFn: mismatchedScraper }
        );
        expect(rejectedSummary).toBe('');

        const matchingBody = 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে এক নারী শ্রমিকের মৃত্যু হয়েছে। স্থানীয়রা তাকে উদ্ধার করে হাসপাতালে নিলে চিকিৎসক মৃত ঘোষণা করেন। পুলিশ ঘটনাস্থল পরিদর্শন করেছে।';
        const matchingScraper = vi.fn(async () => ({
            content: matchingBody,
            contentHtml: `<p>${matchingBody}</p>`,
            image: null,
            publishedTime: '2026-12-03T06:30:00Z',
        }));

        const resolvedDates: string[] = [];
        const unsubDate = subscribeArticleDate('date-backfill-1', (d) => resolvedDates.push(d));
        const validSummary = await requestFullArticleSummary(
            {
                id: 'date-backfill-1',
                title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99112',
                sourceId: 'kaler-kantho',
                content: 'বিস্তারিত দেখতে ক্লিক করুন...',
                pubDate: null,
                isDateUnknown: true,
            },
            { scraperFn: matchingScraper }
        );
        unsubDate();

        expect(validSummary).toContain('সরিষা');
        expect(resolvedDates).toHaveLength(1);
        expect(resolvedDates[0]).toContain('2026-12-03');
    });

    it('rejects an unrelated body even when scrapedTitle matches articleTitle and body mentions Bangladesh/government', () => {
        const title = 'রোহিঙ্গা সংকট ও জলবায়ু পরিবর্তন মোকাবেলায় বাংলাদেশের পাশে থাকার আশ্বাস';
        const unrelatedBody =
            'রাষ্ট্রপতির সঙ্গে কানাডার গভর্নর জেনারেলের বৈঠক। এবার শতভাগ বাড়ছে বিচার বিভাগীয় কর্মকর্তাদের বেতন। সরকারি কর্মকর্তা-কর্মচারী ও সশস্ত্র বাহিনীর পর এবার বিচার বিভাগীয় কর্মকর্তাদের বেতন বাড়ানোর সিদ্ধান্ত নিয়েছে সরকার। বাংলাদেশ জুডিশিয়াল সার্ভিসের জেলা ও দায়রা জজরা নির্ধারিত মূল বেতন পাবেন ১ লাখ ৫৬ হাজার টাকা।';

        expect(isScrapedContentRelevantToTitle(title, unrelatedBody, `${title} | কালের কণ্ঠ`)).toBe(false);

        const matchingBody =
            'রোহিঙ্গা সংকট ও জলবায়ু পরিবর্তন মোকাবেলায় বাংলাদেশের পাশে থাকার আশ্বাস দিয়েছেন কানাডার গভর্নর জেনারেল। বৈঠকে রোহিঙ্গা প্রত্যাবাসন নিয়েও আলোচনা হয়।';
        expect(isScrapedContentRelevantToTitle(title, matchingBody, `${title} | কালের কণ্ঠ`)).toBe(true);
    });

    it('skips meta-filler intros and headline echoes to capture the core why and outcome of the whole article', () => {
        const title = 'ফেসবুক ফিরে পেলেও মন খারাপ ফাহমিদা নবীর';
        const articleBody = [
            'ফেসবুক ফিরে পেলেও মন খারাপ ফাহমিদা নবীর।',
            'সম্প্রতি এক ফেসবুক পোস্টে তিনি এ কথা জানান।',
            'এ নিয়ে সামাজিক যোগাযোগমাধ্যমে ব্যাপক আলোচনা চলছে।',
            'দীর্ঘদিন ধরে হ্যাক হওয়া নিজের অফিশিয়াল ফেসবুক পেজটি সম্প্রতি ফিরে পেয়েছেন জনপ্রিয় সংগীতশিল্পী ফাহমিদা নবী।',
            'তবে আইডি ফিরে পেলেও গত কয়েক বছরের অসংখ্য স্মৃতি, গান ও গুরুত্বপূর্ণ ছবি মুছে যাওয়ায় তিনি চরম হতাশা প্রকাশ করেছেন।',
            'ভক্তদের সতর্ক থাকার আহ্বান জানিয়ে তিনি সাইবার নিরাপত্তা জোরদার করার ওপর গুরুত্ব দিয়েছেন।'
        ].join(' ');

        const summary = generateExtractiveSummary(articleBody, title);

        expect(summary).not.toContain('সামাজিক যোগাযোগমাধ্যমে ব্যাপক আলোচনা চলছে');
        expect(summary).not.toContain('এক ফেসবুক পোস্টে তিনি এ কথা জানান');
        // Must capture the actual "why" (memories/photos deleted causing disappointment)
        expect(summary).toMatch(/মুছে|হতাশা|স্মৃতি/);
        expect(summary.length).toBeLessThanOrEqual(HARD_MAX_CARD_SUMMARY_CHARS);
    });

    it('rejects English-only Native AI output on a Bangla article and falls back to Bangla semantic summary', async () => {
        const destroy = vi.fn();
        window.Summarizer = {
            availability: vi.fn(async () => 'available'),
            create: vi.fn(async () => ({
                summarize: vi.fn(async () => 'This is an English summary returned by a non-Bangla model.'),
                destroy
            }))
        };

        const banglaArticle = [
            'রাজধানীতে বায়ুদূষণ রোধে নতুন কর্মপরিকল্পনা ঘোষণা করেছে পরিবেশ অধিদপ্তর।',
            'অবৈধ ইটভাটা ও কালো ধোঁয়া নির্গমনকারী যানবাহনের বিরুদ্ধে আগামী সপ্তাহ থেকে ভ্রাম্যমাণ আদালত পরিচালনা করা হবে।',
            'এতে শীতকালে ঢাকার বাতাসের মান ৩০ শতাংশ পর্যন্ত উন্নত হবে বলে আশা করছেন বিশেষজ্ঞরা।'
        ].join(' ');

        const summary = await generateSummary(banglaArticle, 'বায়ুদূষণ রোধে নতুন কর্মপরিকল্পনা');

        expect(destroy).toHaveBeenCalledTimes(1);
        expect(/[\u0980-\u09FF]/.test(summary)).toBe(true);
        expect(summary).not.toContain('English summary');
    });

    it('never hangs on downloadable Native AI models and immediately falls back to local semantic summary', async () => {
        const createMock = vi.fn(() => new Promise<never>(() => {})); // would hang forever if called
        window.Summarizer = {
            availability: vi.fn(async () => 'downloadable'),
            create: createMock
        };

        const article = [
            'সরকারি চাকরিতে ৩৯৩টি শূন্য পদে নিয়োগের জন্য নতুন বিজ্ঞপ্তি প্রকাশ করা হয়েছে।',
            'এসএসসি পাস প্রার্থীরা আগামী ৩০ ডিসেম্বর পর্যন্ত অনলাইনে আবেদন করতে পারবেন বলে বিজ্ঞপ্তিতে জানানো হয়েছে।'
        ].join(' ');

        const summary = await generateSummary(article, '৩৯৩ জনের সরকারি চাকরি, এসএসসি পাসে আবেদন');

        expect(createMock).not.toHaveBeenCalled();
        expect(summary).toContain('৩৯৩');
    });

    it('strips leading decorative arrows from generated and cached full-article summaries', async () => {
        const title = 'বাবা, তোমার স্পর্শ সর্বক্ষণ খুঁজে বেড়াই: চঞ্চল চৌধুরী';
        const body = [
            '→ → → বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।',
            'চঞ্চল চৌধুরীর পোস্টের মন্তব্যের ঘরে তেমনটাই দেখা যায়।',
            'নীলকান্ত সরদার নামে একজন লেখেন, বাবার প্রতি এমন ভালোবাসা সবার জন্য অনুপ্রেরণা।'
        ].join(' ');

        const summary = generateExtractiveSummary(body, title);
        expect(summary).not.toMatch(/^[→←⇒➜➔➤►▸▶»›]/);
        expect(summary).not.toContain('→ → →');
        expect(summary).toContain('বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর');

        // Cached full summary persisted with leading arrows must be sanitized on read
        const { saveFullSummaryToDb } = await import('../services/database/repositories/summaryCacheRepository');
        await saveFullSummaryToDb({
            articleId: 'risingbd-arrow-1',
            contentHash: 'h1',
            summary: '→ → → বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।',
        });

        const loaded = await requestFullArticleSummary({
            id: 'risingbd-arrow-1',
            title,
            link: 'https://www.risingbd.com/entertainment/news/1',
        });
        expect(loaded).toBe('বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।');
    });
});
