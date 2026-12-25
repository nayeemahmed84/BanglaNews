import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    extractJsonFromText,
} from './generativeEngine';
import {
    computeBuiltinSemanticVector,
    findNearDuplicatePairs,
    matchSemanticTopic,
    scoreAgainstTasteVectors,
    updateInterestTasteVectors,
} from './embeddingEngine';
import {
    applyEngagementToProfile,
    explainArticleInterest,
    scoreArticleInterest,
} from '../interestProfile';
import {
    buildStorylineTimeline,
    classifySuspectBoilerplateBlocks,
    extractArticleKeyFacts,
    extractPhotoCardPresets,
    generateWeeklyReadingInsights,
    rewriteClickbaitHeadline,
} from './intelligenceFeatures';
import { synthesizeStoryCluster } from './aiFeatures';
import type { NewsArticle, ReadingHistory } from '../../types';

vi.mock('../database/repositories/aiRepository', () => ({
    getAiCacheEntry: vi.fn(async () => null),
    saveAiCacheEntry: vi.fn(async () => undefined),
    getArticleEmbeddingsByModel: vi.fn(async () => new Map()),
    upsertArticleEmbeddings: vi.fn(async () => undefined),
}));

vi.mock('../database/repositories/boilerplateRepository', () => ({
    recordCleanerObservations: vi.fn(async () => undefined),
}));

vi.mock('../search', () => ({
    searchArticles: vi.fn(async () => ({ results: [], totalCount: 0, tookMs: 1, query: '' })),
    searchResultToArticle: (r: { id: string; title: string; source: string }) => ({
        id: r.id,
        title: r.title,
        link: '',
        pubDate: new Date().toISOString(),
        content: '',
        source: r.source,
    }),
}));

describe('Local AI Intelligence Suite', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('extracts JSON from raw text, fenced code blocks, and wrapped prose', () => {
        expect(extractJsonFromText<{ ok: boolean }>('{"ok": true}')).toEqual({ ok: true });
        expect(extractJsonFromText<{ n: number }>('Here:\n```json\n{"n": 42}\n```')).toEqual({ n: 42 });
        expect(extractJsonFromText<{ a: string }>('Prefix {"a":"bangla"} suffix')).toEqual({ a: 'bangla' });
        expect(extractJsonFromText('no json here')).toBeNull();
    });

    it('maintains distinct multi-centroid reading taste vectors', () => {
        const cricketVec = computeBuiltinSemanticVector('ক্রিকেট বিসিবি উইকেট সেঞ্চুরি ম্যাচ টেস্ট');
        const econVec = computeBuiltinSemanticVector('ব্যাংক মুদ্রাস্ফীতি বাজেট ডলার রেমিট্যান্স শেয়ারবাজার');

        let clusters = updateInterestTasteVectors(undefined, cricketVec, 1.0, { mergeThreshold: 0.5 });
        clusters = updateInterestTasteVectors(clusters, econVec, 1.0, { mergeThreshold: 0.5 });

        expect(clusters.length).toBe(2);
        expect(scoreAgainstTasteVectors(cricketVec, clusters)).toBeGreaterThan(0.8);
        expect(scoreAgainstTasteVectors(econVec, clusters)).toBeGreaterThan(0.8);
    });

    it('matches followed topics semantically across Bangla and English', () => {
        const englishCricketArticle = computeBuiltinSemanticVector('BCB announces ODI squad for Tigers cricket tour');
        const hit = matchSemanticTopic('ক্রিকেট', englishCricketArticle, 0.25);
        expect(hit.matched).toBe(true);

        const unrelated = computeBuiltinSemanticVector('নতুন স্মার্টফোন ক্যামেরা ব্যাটারি রিভিউ');
        expect(matchSemanticTopic('ক্রিকেট', unrelated, 0.34).matched).toBe(false);
    });

    it('explains interest recommendations in Bangla', () => {
        const article: Partial<NewsArticle> = {
            id: 'art-1',
            title: 'BCB Tigers win ODI cricket match',
            source: 'Daily Star',
            sourceId: 'ds',
            category: 'Sports',
            pubDate: new Date().toISOString(),
        };
        const profile = applyEngagementToProfile(null, {
            article: {
                id: 'prev-1',
                title: 'বাংলাদেশ ক্রিকেট দলের দুর্দান্ত জয়',
                source: 'Daily Star',
                sourceId: 'ds',
                category: 'Sports',
            },
            activeReadMs: 60_000,
            totalOpenMs: 60_000,
            expectedReadMs: 60_000,
            maxScrollDepth: 0.9,
        });
        expect(scoreArticleInterest(article, profile, { followedTopics: ['ক্রিকেট'] })).toBeGreaterThan(0.3);
        const reasons = explainArticleInterest(article, profile, ['ক্রিকেট']);
        expect(reasons.length).toBeGreaterThan(0);
    });

    it('detects near-duplicate cross-source articles', () => {
        const a: Partial<NewsArticle> = {
            id: 'a1',
            title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা',
            source: 'Source A',
            sourceId: 'src-a',
            content: 'কারিগরি ত্রুটির কারণে আজ সকালে মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা করা হয়েছে।',
        };
        const b: Partial<NewsArticle> = {
            id: 'b1',
            title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা',
            source: 'Source B',
            sourceId: 'src-b',
            content: 'কারিগরি ত্রুটির কারণে আজ সকালে মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা করা হয়েছে।',
        };
        const pairs = findNearDuplicatePairs([a, b], undefined, 0.9);
        expect(pairs.length).toBe(1);
        expect(pairs[0].similarity).toBeGreaterThanOrEqual(0.99);
    });

    it('rewrites clickbait headline cleanly via offline lead extraction', async () => {
        const res = await rewriteClickbaitHeadline({
            id: 'cb-1',
            title: 'জানলে অবাক হবেন যা বললেন কোচ!!!',
            content: 'বাংলাদেশ ক্রিকেট দলের কোচ জানিয়েছেন আগামী সিরিজে তিনজন নতুন বোলার সুযোগ পাবেন। এটি দলের জন্য বড় পরীক্ষা।',
        });
        expect(res.factualHeadline).toContain('তিনজন নতুন বোলার');
        expect(res.isRewritten).toBe(true);
    });

    it('extracts structured key facts, numbers, quotes, and photo-card presets offline', async () => {
        const art: Partial<NewsArticle> = {
            id: 'kf-1',
            title: 'বাংলাদেশ ব্যাংক ৫০০ কোটি টাকা রিজার্ভ বৃদ্ধির ঘোষণা দিল',
            source: 'প্রথম আলো',
            content:
                'সোমবার বাংলাদেশ ব্যাংক জানায় যে বৈদেশিক মুদ্রার রিজার্ভ ৫০০ কোটি টাকা বেড়েছে। গভর্নর বলেন, “রেমিট্যান্স প্রবাহ বাড়ায় অর্থনীতিতে স্বস্তি ফিরেছে।” চট্টগ্রামেও রপ্তানি ১২ শতাংশ বৃদ্ধি পেয়েছে।',
        };
        const facts = await extractArticleKeyFacts(art);
        expect(facts.numbers.length).toBeGreaterThan(0);
        expect(facts.pullQuote).toContain('রেমিট্যান্স');
        expect(facts.where).toContain('চট্টগ্রাম');

        const presets = await extractPhotoCardPresets(art);
        expect(presets.pullQuote).toContain('রেমিট্যান্স');
        expect(presets.bullets.length).toBeGreaterThan(0);
    });

    it('classifies suspect promo/newsletter boilerplate blocks offline', async () => {
        const res = await classifySuspectBoilerplateBlocks('src-x', 'art-x', [
            'আমাদের গুগল নিউজ চ্যানেল ফলো করুন ও সাবস্ক্রাইব করুন',
            'বাংলাদেশে গত ২৪ ঘণ্টায় ডেঙ্গুতে নতুন করে ৫ জন হাসপাতালে ভর্তি হয়েছেন।',
        ]);
        expect(res.results[0].isJunk).toBe(true);
        expect(res.results[1].isJunk).toBe(false);
        expect(res.recordedJunkCount).toBe(1);
    });

    it('builds storyline timeline and detects cluster numeric differences', async () => {
        const now = Date.now();
        const earlier: NewsArticle = {
            id: 'tl-1',
            title: 'মেট্রোরেল ভাড়া বৃদ্ধির প্রস্তাব নিয়ে বৈঠক',
            link: '',
            pubDate: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(),
            content: 'মেট্রোরেল ভাড়া ৫০ কোটি টাকা ঘাটতি পূরণে বাড়ানোর প্রস্তাব।',
            source: 'উৎস ১',
        };
        const latest: NewsArticle = {
            id: 'tl-2',
            title: 'মেট্রোরেল ভাড়া বৃদ্ধির প্রস্তাব বাতিল করল সরকার',
            link: '',
            pubDate: new Date(now).toISOString(),
            content: 'মেট্রোরেল ভাড়া ৬০ কোটি টাকা ভর্তুকি দিয়ে অপরিবর্তিত রাখা হয়েছে।',
            source: 'উৎস ২',
        };
        const timeline = await buildStorylineTimeline(latest, [earlier], 14);
        expect(timeline.events.length).toBe(2);
        expect(timeline.deltaSummary).toContain('উৎস ২');

        const cluster = await synthesizeStoryCluster([earlier, latest]);
        expect(cluster.differences?.length).toBeGreaterThan(0);
        expect(cluster.factVsOpinion).toBeTruthy();
    });

    it('generates weekly reading insights with mood breakdown and blind spots', async () => {
        const history: ReadingHistory = {
            version: 1,
            records: {
                r1: {
                    id: 'r1',
                    readAt: new Date().toISOString(),
                    dateKey: new Date().toISOString().slice(0, 10),
                    category: 'Sports',
                    source: 'প্রথম আলো',
                    sourceId: 'pa',
                    title: 'বাংলাদেশের দুর্দান্ত জয় ও সাফল্য',
                },
                r2: {
                    id: 'r2',
                    readAt: new Date().toISOString(),
                    dateKey: new Date().toISOString().slice(0, 10),
                    category: 'Sports',
                    source: 'ডেইলি স্টার',
                    sourceId: 'ds',
                    title: 'সড়ক দুর্ঘটনায় নিহত ৩ জন',
                },
            },
        };
        const feed: NewsArticle[] = [
            { id: 'f1', title: 'বাজেট', link: '', pubDate: null, content: '', source: 'A', category: 'Business' },
            { id: 'f2', title: 'এআই', link: '', pubDate: null, content: '', source: 'B', category: 'Technology' },
        ];
        const insights = await generateWeeklyReadingInsights(history, feed);
        expect(insights.totalLast7Days).toBe(2);
        expect(insights.moodBreakdown.uplifting).toBe(1);
        expect(insights.moodBreakdown.distressing).toBe(1);
        expect(insights.blindSpots).toContain('Business');
        expect(insights.sourceDiversityScore).toBe(100);
    });
});
