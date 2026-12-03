import { describe, it, expect } from 'vitest';
import {
    clusterArticles,
    getArticleSimilarity,
    findNewlyArrivedRelatedReadArticles
} from './storyClustering';

import type { NewsArticle } from '../types';

const makeArticle = (
    overrides: Partial<NewsArticle> & { id: string; title: string; source: string; sourceId: string }
) => ({
    id: overrides.id,
    title: overrides.title,
    link: overrides.link,
    shortContent: overrides.shortContent || '',
    content: overrides.content || '',
    source: overrides.source,
    sourceId: overrides.sourceId,
    category: overrides.category || 'General',
    pubDate: overrides.pubDate === undefined ? '2026-11-30T10:00:00Z' : overrides.pubDate,
    isDateUnknown: overrides.isDateUnknown ?? false,
});

describe('Intelligent multi-source storyClustering', () => {
    it('clusters similar Bengali news from different sources despite case inflections and punctuation', () => {
        const articles = [
            makeArticle({
                id: 'pa-1',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ',
                pubDate: '2026-11-30T12:00:00Z',
            }),
            makeArticle({
                id: 'bbc-1',
                source: 'বিবিসি বাংলা',
                sourceId: 'bbc-bangla',
                title: 'ঢাকার মেট্রোরেলের চলাচল স্থগিত, ভোগান্তিতে যাত্রীরা',
                pubDate: '2026-11-30T11:30:00Z',
            }),
            makeArticle({
                id: 'bd-1',
                source: 'বিডিনিউজ২৪',
                sourceId: 'bdnews24',
                title: 'মেট্রোরেল বন্ধ থাকায় ঢাকায় যাত্রীদের ভোগান্তি',
                pubDate: '2026-11-30T11:00:00Z',
            }),
        ];

        const clusters = clusterArticles(articles);
        expect(clusters).toHaveLength(1);
        expect(clusters[0].isCluster).toBe(true);
        expect(clusters[0].count).toBe(3);
        expect(clusters[0].primary.id).toBe('pa-1');
        expect(clusters[0].sources).toEqual(['প্রথম আলো', 'বিবিসি বাংলা', 'বিডিনিউজ২৪']);
    });

    it('clusters articles across Bengali spelling/digit variants and lead-content overlap', () => {
        const articles = [
            makeArticle({
                id: 'src-a',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                category: 'Bangladesh',
                title: 'গাজীপুরে পোশাক কারখানায় আগুনে নিহত ৭',
                shortContent: 'গাজীপুরের কোনাবাড়ী এলাকায় পোশাক কারখানায় ভয়াবহ আগুনে ৭ শ্রমিক নিহত ও ১৫ জন আহত হয়েছেন।',
                pubDate: '2026-11-30T12:00:00Z',
            }),
            makeArticle({
                id: 'src-b',
                source: 'ডেইলি স্টার বাংলা',
                sourceId: 'daily-star',
                category: 'Bangladesh',
                title: 'কোনাবাড়ীতে ফ্যাক্টরিতে ভয়াবহ অগ্নিকাণ্ড, 7 শ্রমিকের মৃত্যু',
                shortContent: 'গাজীপুর কোনাবাড়ী এলাকায় পোশাক কারখানায় অগ্নিকাণ্ডে 7 জন নিহত এবং 15 শ্রমিক আহত হয়েছেন।',
                pubDate: '2026-11-30T11:45:00Z',
            }),
        ];

        const clusters = clusterArticles(articles);
        expect(clusters).toHaveLength(1);
        expect(clusters[0].count).toBe(2);
    });

    it('clusters quote-style and fact-style headlines when lead content describes the same event', () => {
        const articles = [
            makeArticle({
                id: 'q-1',
                source: 'সময় টিভি',
                sourceId: 'somoy-tv',
                category: 'Sports',
                title: 'এটা আমাদের জন্য বড় ধাক্কা: তামিম',
                shortContent: 'বিশ্বকাপ স্কোয়াড থেকে বাদ পড়ার পর সংবাদ সম্মেলনে তামিম ইকবাল বলেন, বিসিবির সিদ্ধান্ত অপ্রত্যাশিত।',
                pubDate: '2026-11-30T10:30:00Z',
            }),
            makeArticle({
                id: 'f-1',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                category: 'Sports',
                title: 'বিশ্বকাপ দল থেকে বাদ পড়লেন তামিম ইকবাল',
                shortContent: 'আসন্ন বিশ্বকাপ স্কোয়াড ঘোষণা করেছে বিসিবি। সংবাদ সম্মেলনে তামিম ইকবাল বলেন এটি অপ্রত্যাশিত সিদ্ধান্ত।',
                pubDate: '2026-11-30T10:00:00Z',
            }),
        ];

        const clusters = clusterArticles(articles);
        expect(clusters).toHaveLength(1);
        expect(clusters[0].count).toBe(2);
    });

    it('does not merge two articles from the same source into one multi-source cluster', () => {
        const articles = [
            makeArticle({
                id: 'pa-a',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ',
                pubDate: '2026-11-30T12:00:00Z',
            }),
            makeArticle({
                id: 'pa-b',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                title: 'ঢাকায় মেট্রোরেল চলাচল বন্ধে যাত্রীদের ভোগান্তি',
                pubDate: '2026-11-30T11:30:00Z',
            }),
        ];

        const clusters = clusterArticles(articles);
        expect(clusters).toHaveLength(2);
        expect(clusters.every((c) => !c.isCluster)).toBe(true);
    });

    it('does not falsely cluster unrelated stories from different categories or events', () => {
        const articles = [
            makeArticle({
                id: 'sport-1',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                category: 'Sports',
                title: 'বাংলাদেশ বনাম ভারত টেস্ট ক্রিকেট ম্যাচ শুরু',
                pubDate: '2026-11-30T12:00:00Z',
            }),
            makeArticle({
                id: 'biz-1',
                source: 'বিবিসি বাংলা',
                sourceId: 'bbc-bangla',
                category: 'Business',
                title: 'বাংলাদেশ ও ভারতের বাণিজ্য ও জ্বালানি বৈঠক অনুষ্ঠিত',
                pubDate: '2026-11-30T11:30:00Z',
            }),
        ];

        const clusters = clusterArticles(articles);
        expect(clusters).toHaveLength(2);
        expect(getArticleSimilarity(articles[0], articles[1])).toBeLessThan(0.3);
    });

    it('does not cluster articles published more than 72 hours apart', () => {
        const articles = [
            makeArticle({
                id: 'new-1',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ',
                pubDate: '2026-11-30T12:00:00Z',
            }),
            makeArticle({
                id: 'old-1',
                source: 'বিবিসি বাংলা',
                sourceId: 'bbc-bangla',
                title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ',
                pubDate: '2026-11-25T12:00:00Z',
            }),
        ];

        const clusters = clusterArticles(articles);
        expect(clusters).toHaveLength(2);
    });

    it('never clusters duplicate articles or same outlet with different sourceId formats (kaler-kantho vs kalerkantho)', () => {
        const duplicateLinkArticles = [
            makeArticle({
                id: 'kk-1',
                source: 'কালের কণ্ঠ',
                sourceId: 'kalerkantho',
                title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99111',
                pubDate: null,
                isDateUnknown: true,
            }),
            makeArticle({
                id: 'kk-2',
                source: 'কালের কণ্ঠ',
                sourceId: 'kaler-kantho',
                title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99111/',
                pubDate: null,
                isDateUnknown: true,
            }),
        ];

        const deduped = clusterArticles(duplicateLinkArticles);
        expect(deduped).toHaveLength(1);
        expect(deduped[0].isCluster).toBe(false);
        expect(deduped[0].related).toHaveLength(0);

        const sameOutletDifferentUrls = [
            makeArticle({
                id: 'kk-a',
                source: 'কালের কণ্ঠ',
                sourceId: 'kalerkantho',
                title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99111',
            }),
            makeArticle({
                id: 'kk-b',
                source: 'কালের কণ্ঠ',
                sourceId: 'kaler-kantho',
                title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99112',
            }),
        ];

        const separate = clusterArticles(sameOutletDifferentUrls);
        expect(separate).toHaveLength(2);
        expect(separate.every((c) => !c.isCluster)).toBe(true);
    });
});


describe('findNewlyArrivedRelatedReadArticles', () => {
    it('returns newly arrived similar articles when they cluster with an already-read article', () => {
        const articles = [
            makeArticle({
                id: 'bt-1',
                source: 'বাংলা ট্রিবিউন',
                sourceId: 'bangla-tribune',
                title: 'সেরা ইউএনওকে স্ত্রীসহ হজ্বে পাঠাবেন ধর্মমন্ত্রী',
                pubDate: '2026-12-01T08:50:00Z',
            }),
            makeArticle({
                id: 'jago-1',
                source: 'জাগো নিউজ ২৪',
                sourceId: 'jago-news',
                title: 'স্ত্রীসহ হজের সুযোগ পেতে যা করতে হবে ইউএনওদের, জানালেন ধর্মমন্ত্রী',
                pubDate: '2026-12-01T07:42:00Z',
            }),
            makeArticle({
                id: 'dp-1',
                source: 'ঢাকা পোস্ট',
                sourceId: 'dhaka-post',
                title: 'সেরা ইউএনওকে স্ত্রীসহ হজ্বে পাঠাবেন ধর্মমন্ত্রী',
                pubDate: '2026-12-01T08:45:00Z',
            }),
            makeArticle({
                id: 'unrelated-new',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                category: 'Sports',
                title: 'বাংলাদেশ ক্রিকেট দলের নতুন কোচ নিয়োগ চূড়ান্ত',
                pubDate: '2026-12-01T08:55:00Z',
            }),
        ];

        const readIds = new Set(['jago-1']);
        const newlyArrivedIds = new Set(['bt-1', 'dp-1', 'unrelated-new']);

        const autoRead = findNewlyArrivedRelatedReadArticles(articles, readIds, newlyArrivedIds);
        const autoReadIds = autoRead.map((a) => a.id).sort();

        expect(autoReadIds).toEqual(['bt-1', 'dp-1']);
    });

    it('does not auto-mark already-present unread siblings that were not newly arrived', () => {
        const articles = [
            makeArticle({
                id: 'existing-unread',
                source: 'বাংলা ট্রিবিউন',
                sourceId: 'bangla-tribune',
                title: 'সেরা ইউএনওকে স্ত্রীসহ হজ্বে পাঠাবেন ধর্মমন্ত্রী',
                pubDate: '2026-12-01T08:50:00Z',
            }),
            makeArticle({
                id: 'jago-1',
                source: 'জাগো নিউজ ২৪',
                sourceId: 'jago-news',
                title: 'স্ত্রীসহ হজের সুযোগ পেতে যা করতে হবে ইউএনওদের, জানালেন ধর্মমন্ত্রী',
                pubDate: '2026-12-01T07:42:00Z',
            }),
        ];

        const autoRead = findNewlyArrivedRelatedReadArticles(
            articles,
            new Set(['jago-1']),
            new Set()
        );
        expect(autoRead).toEqual([]);
    });

    it('auto-marks bridged unread siblings when a new arrival merges them into an already-read cluster', () => {
        const prevArticles = [
            makeArticle({
                id: 'channel-i-sg',
                source: 'চ্যানেল আই',
                sourceId: 'channel-i',
                category: 'Sports',
                title: 'সিঙ্গাপুরকে উড়িয়ে জয় তুলেছে বাংলাদেশের মেয়েরা',
                pubDate: '2026-12-01T14:27:07Z',
            }),
            makeArticle({
                id: 'jago-sg',
                source: 'জাগো নিউজ ২৪',
                sourceId: 'jago-news',
                category: 'Sports',
                title: 'প্রথমার্ধেই ৫ গোল, নতুন কোচের অধীনে সিঙ্গাপুরকে উড়িয়ে দিলো বাংলাদেশ',
                pubDate: '2026-12-01T14:21:11Z',
            }),
            makeArticle({
                id: 'daily-star-sg',
                source: 'ডেইলি স্টার বাংলা',
                sourceId: 'daily-star',
                category: 'Sports',
                title: 'তহুরার জোড়া গোলে সিঙ্গাপুরকে উড়িয়ে দিল বাংলাদেশ',
                pubDate: null,
                isDateUnknown: true,
            }),
            makeArticle({
                id: 'bdnews-sg',
                source: 'বিডিনিউজ২৪',
                sourceId: 'bdnews24',
                category: 'Sports',
                title: 'সিঙ্গাপুরের জালে গোল উৎসব তহুরা-ঋতুপর্ণাদের',
                pubDate: null,
                isDateUnknown: true,
            }),
        ];

        const kalbelaNew = makeArticle({
            id: 'kalbela-sg',
            source: 'কালবেলা',
            sourceId: 'kalbela-',
            category: 'Sports',
            title: 'সিঙ্গাপুরকে ৫-১ গোলে উড়িয়ে উড়ন্ত সূচনা করল বাংলাদেশের মেয়েরা',
            shortContent: 'তহুরার জোড়া গোলে সিঙ্গাপুরকে ৫-১ গোলে উড়িয়ে দিলো বাংলাদেশ।',
            pubDate: '2026-12-01T14:37:47Z',
        });

        const mergedArticles = [kalbelaNew, ...prevArticles];
        const readIds = new Set(['channel-i-sg', 'jago-sg']);
        const newlyArrivedIds = new Set(['kalbela-sg']);

        const autoRead = findNewlyArrivedRelatedReadArticles(
            mergedArticles,
            readIds,
            newlyArrivedIds,
            { prevArticles }
        );
        const autoReadIds = autoRead.map((a) => a.id);

        expect(autoReadIds).toContain('kalbela-sg');
        expect(autoReadIds).toContain('daily-star-sg');
    });
});
