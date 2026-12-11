import { describe, it, expect } from 'vitest';
import {
    computeBuiltinSemanticVector,
    cosineSimilarity,
    classifyCategorySemantic,
    updateInterestCentroidVector,
} from './embeddingEngine';
import {
    encodeFloat32Base64,
    decodeFloat32Base64,
} from '../database/repositories/aiRepository';
import { isLoopbackUrl } from './config';
import {
    askArticleQuestion,
    generateDailyEditionBriefing,
    getPhotoCardSummaryLimits,
    suggestPhotoCardCopy,
    summarizeWholeArticleLocally,
    synthesizeStoryCluster,
} from './aiFeatures';
import {
    resetSummaryMemoryCache,
    subscribeArticleSummary,
} from '../../utils/textAnalysis';
import { detectTextLanguage } from './generativeEngine';
import { analyzeImageSaliencyPixels } from '../../utils/smartFraming';
import { computeSubjectAlphaMask } from '../../utils/subjectCutout';
import { extractTrendingEntities } from '../../utils/banglaNer';
import { analyzeArticleIntelligence } from '../../utils/feedIntelligence';
import { clusterArticles } from '../../utils/storyClustering';
import {
    applyEngagementToProfile,
    createEmptyInterestProfile,
    scoreArticleInterest,
} from '../interestProfile';
import type { NewsArticle } from '../../types';

describe('Pillar 1: Multilingual Bangla <-> English Embeddings & Vector Intelligence', () => {
    it('aligns cross-lingual Bangla and English news concepts into high cosine similarity', () => {
        const banglaFlood = computeBuiltinSemanticVector('সিলেটে ভয়াবহ বন্যা ও ভারী বৃষ্টিতে জনজীবন বিপর্যস্ত');
        const englishFlood = computeBuiltinSemanticVector('Severe flood and heavy monsoon rainfall disrupt Sylhet');
        const unrelatedCricket = computeBuiltinSemanticVector('Bangladesh cricket team wins ODI match with century');

        const crossLingualSim = cosineSimilarity(banglaFlood, englishFlood);
        const unrelatedSim = cosineSimilarity(banglaFlood, unrelatedCricket);

        expect(crossLingualSim).toBeGreaterThan(0.35);
        expect(crossLingualSim).toBeGreaterThan(unrelatedSim + 0.25);
    });

    it('round-trips Float32Array embeddings cleanly via Base64 for portable SQLite storage', () => {
        const original = computeBuiltinSemanticVector('বাংলাদেশ ব্যাংকের নতুন মুদ্রানীতি ও রিজার্ভ ঘোষণা');
        const b64 = encodeFloat32Base64(original);
        const decoded = decodeFloat32Base64(b64);

        expect(decoded.length).toBe(original.length);
        expect(cosineSimilarity(original, decoded)).toBeGreaterThan(0.9999);
    });

    it('performs zero-shot semantic categorization on Bangla & English text', () => {
        expect(classifyCategorySemantic('নতুন স্যাটেলাইট ও স্টারলিংক ইন্টারনেট প্রযুক্তি চালু').category).toBe('Technology');
        expect(classifyCategorySemantic('Central bank announces new forex reserve and inflation policy').category).toBe('Business');
        expect(classifyCategorySemantic('এডিস মশা ও ডেঙ্গু জ্বর প্রতিরোধে হাসপাতালের নতুন উদ্যোগ').category).toBe('Health');
    });

    it('clusters cross-lingual Bangla and English articles covering the same event', () => {
        const now = new Date().toISOString();
        const articles: NewsArticle[] = [
            {
                id: 'bn-1',
                title: 'সিলেটে ভয়াবহ বন্যা, ভারী বৃষ্টিতে পানিবন্দী লাখো মানুষ',
                shortContent: 'টানা বৃষ্টি ও উজানের ঢলে নদীর পানি বিপৎসীমার উপরে',
                content: '',
                link: 'https://prothomalo.com/flood-1',
                pubDate: now,
                source: 'প্রথম আলো',
                sourceId: 'prothomalo',
            },
            {
                id: 'en-1',
                title: 'Severe flood hits Sylhet as heavy monsoon rain swamps rivers',
                shortContent: 'Waterlogging and flooding displace thousands amid continuous rainfall',
                content: '',
                link: 'https://thedailystar.net/flood-1',
                pubDate: now,
                source: 'The Daily Star',
                sourceId: 'dailystar',
            },
        ];

        const clusters = clusterArticles(articles, { threshold: 0.3 });
        expect(clusters.length).toBe(1);
        expect(clusters[0].count).toBe(2);
    });

    it('learns a semantic interest centroid vector and boosts semantically matching unread articles', () => {
        const now = Date.now();
        let profile = createEmptyInterestProfile(now);
        profile = applyEngagementToProfile(profile, {
            article: {
                id: 'read-1',
                title: 'বাংলাদেশ ব্যাংক রিজার্ভ ও ডলার বিনিময় হার নিয়ে নতুন ঘোষণা দিয়েছে',
                category: 'Business',
                source: 'Prothom Alo',
            },
            activeReadMs: 65_000,
            totalOpenMs: 70_000,
            expectedReadMs: 60_000,
            maxScrollDepth: 0.9,
            timestamp: now,
        });

        expect(profile.interestVector?.length).toBe(256);

        const semanticMatchScore = scoreArticleInterest(
            {
                id: 'cand-1',
                title: 'Central bank forex reserve and inflation outlook improves',
                category: 'General',
                source: 'Other Source',
                pubDate: new Date(now).toISOString(),
            },
            profile,
            { now }
        );
        const unrelatedScore = scoreArticleInterest(
            {
                id: 'cand-2',
                title: 'নতুন বাংলা সিনেমার গান ও নায়িকার ফ্যাশন আলোচনা',
                category: 'General',
                source: 'Other Source',
                pubDate: new Date(now).toISOString(),
            },
            profile,
            { now }
        );

        expect(semanticMatchScore).toBeGreaterThan(unrelatedScore);

        // Centroid update stays L2-normalized
        const updated = updateInterestCentroidVector(
            profile.interestVector,
            computeBuiltinSemanticVector('ডলার ও রেমিট্যান্স প্রবাহ বৃদ্ধি'),
            0.5
        );
        const norm = Math.sqrt(updated.reduce((acc, v) => acc + v * v, 0));
        expect(norm).toBeCloseTo(1, 2);
    });
});

describe('Pillar 2: Local Generative Reading, Security & Grounded Offline Fallbacks', () => {
    it('strictly enforces loopback-only endpoints for local AI bridge', () => {
        expect(isLoopbackUrl('http://127.0.0.1:11434')).toBe(true);
        expect(isLoopbackUrl('http://localhost:1234')).toBe(true);
        expect(isLoopbackUrl('https://evil.example.com:11434')).toBe(false);
        expect(isLoopbackUrl('http://192.168.1.50:11434')).toBe(false);
    });

    it('detects Bangla vs English text accurately', () => {
        expect(detectTextLanguage('ঢাকায় মেট্রোরেল চলাচল স্বাভাবিক রয়েছে')).toBe('bn');
        expect(detectTextLanguage('Dhaka metro rail resumes normal operations today')).toBe('en');
    });

    it('synthesizes multi-source story clusters offline with source angles', async () => {
        const now = new Date().toISOString();
        const clusterArticlesList: NewsArticle[] = [
            {
                id: 'c1',
                title: 'ঢাকায় নতুন মেট্রোরেল স্টেশন উদ্বোধন',
                shortContent: 'নতুন স্টেশন চালু হওয়ায় মতিঝিল ও উত্তরা রুটে যাত্রীদের সময় বাঁচবে। প্রতিদিন লক্ষাধিক যাত্রী সুবিধা পাবেন।',
                content: '',
                link: 'https://a.test/1',
                pubDate: now,
                source: 'প্রথম আলো',
            },
            {
                id: 'c2',
                title: 'মেট্রোরেলের নতুন স্টেশনে প্রথম দিনেই যাত্রীদের ভিড়',
                shortContent: 'সকাল থেকেই টিকিট কাউন্টারে দীর্ঘ সারি দেখা গেছে। ভাড়া অপরিবর্তিত রয়েছে বলে কর্তৃপক্ষ জানিয়েছে।',
                content: '',
                link: 'https://b.test/2',
                pubDate: now,
                source: 'বিবিসি বাংলা',
            },
        ];

        const synthesis = await synthesizeStoryCluster(clusterArticlesList);
        expect(synthesis.overview.length).toBeGreaterThan(15);
        expect(synthesis.sourceAngles.length).toBe(2);
    });

    it('generates daily edition briefing, grounded article Q&A, and Photo Card copy offline', async () => {
        const sampleArticle: NewsArticle = {
            id: 'qa-1',
            title: 'দেশের বৈদেশিক মুদ্রার রিজার্ভ ২২ বিলিয়ন ডলার ছাড়াল',
            content:
                'রেমিট্যান্স প্রবাহ বৃদ্ধি পাওয়ায় বাংলাদেশের বৈদেশিক মুদ্রার রিজার্ভ বেড়ে ২২ বিলিয়ন ডলার অতিক্রম করেছে। কেন্দ্রীয় ব্যাংক জানিয়েছে, প্রবাসী আয় ও রপ্তানি বৃদ্ধির ফলে বাজারে ডলারের সংকট কমেছে। আগামী মাসে আমদানি ব্যয় মেটানো আরও সহজ হবে বলে অর্থনীতিবিদেরা আশা করছেন।',
            link: 'https://a.test/reserve',
            pubDate: new Date().toISOString(),
            source: 'প্রথম আলো',
            category: 'Business',
        };

        const qa = await askArticleQuestion(sampleArticle, 'রিজার্ভ বাড়ার মূল কারণ কী?');
        expect(qa.answer).toContain('রেমিট্যান্স');
        expect(qa.citations.length).toBeGreaterThan(0);

        const briefing = await generateDailyEditionBriefing('প্রাতঃকালীন সংস্করণ', [sampleArticle]);
        expect(briefing.briefing).toContain('প্রাতঃকালীন সংস্করণ');
        expect(briefing.takeaways.length).toBe(1);

        const copy = await suggestPhotoCardCopy(sampleArticle, 'square');
        expect(copy.headline).toContain('**');
    });

    it('generates ratio-aware whole-article summaries and syncs card + modal key-point summaries live', async () => {
        resetSummaryMemoryCache();
        const fullArticle: NewsArticle = {
            id: 'sync-ai-1',
            title: 'ঢাকায় নতুন মেট্রোরেল রুটের অনুমোদন দিল একনেক',
            summary: 'সংক্ষিপ্ত আরএসএস টিজার।',
            content: [
                'রাজধানীর যানজট নিরসনে নতুন মেট্রোরেল রুটের অনুমোদন দিয়েছে সরকার।',
                'মঙ্গলবার একনেক বৈঠকে ১৫ হাজার কোটি টাকার এই প্রকল্প চূড়ান্ত অনুমোদন পায় বলে পরিকল্পনা মন্ত্রণালয় জানিয়েছে।',
                'নতুন রুটটি গাবতলী থেকে দাশেরকান্দি পর্যন্ত বিস্তৃত হবে এবং প্রতিদিন পাঁচ লাখ যাত্রী পরিবহন করতে পারবে।',
                'আগামী জানুয়ারি থেকে সম্ভাব্যতা যাচাই ও ভূমি অধিগ্রহণের কাজ শুরু হবে এবং তিন বছরের মধ্যে নির্মাণ শেষ করার লক্ষ্যমাত্রা নির্ধারণ করা হয়েছে।',
            ].join(' '),
            link: 'https://a.test/metro-sync',
            pubDate: new Date().toISOString(),
            source: 'প্রথম আলো',
            category: 'National',
        };

        // Ratio limits respect ShareCard ratio IDs
        expect(getPhotoCardSummaryLimits('square').maxChars).toBeLessThan(
            getPhotoCardSummaryLimits('story').maxChars
        );
        expect(getPhotoCardSummaryLimits('portrait').normalizedRatio).toBe('portrait');
        expect(getPhotoCardSummaryLimits('landscape').normalizedRatio).toBe('landscape');

        // Unified card summary publishes to live NewsCard subscribers
        const cardUpdates: string[] = [];
        const unsub = subscribeArticleSummary('sync-ai-1', (s) => cardUpdates.push(s));
        let offlineFired = '';
        const cardRes = await summarizeWholeArticleLocally(fullArticle, {
            preset: 'card',
            allowLocalLlm: false,
            onOfflineReady: (s) => {
                offlineFired = s;
            },
        });
        expect(offlineFired.length).toBeGreaterThan(30);
        expect(cardRes.summary).toBe(offlineFired);
        expect(cardUpdates).toContain(cardRes.summary);

        // Modal "মূল পয়েন্ট কী?" also syncs back to live card subscribers
        const beforeCount = cardUpdates.length;
        const qaRes = await askArticleQuestion(fullArticle, 'মূল পয়েন্ট কী?');
        expect(qaRes.answer.length).toBeGreaterThan(30);
        expect(cardUpdates.length).toBeGreaterThan(beforeCount);
        unsub();

        // Photo card copy prefers full content over short RSS summary
        const photoCopy = await suggestPhotoCardCopy(fullArticle, 'story');
        expect(photoCopy.subtitle).not.toBe('সংক্ষিপ্ত আরএসএস টিজার।');
        expect(photoCopy.subtitle).toMatch(/মেট্রোরেল|একনেক|যানজট|গাবতলী/);
    });
});

describe('Pillar 4: On-Device Vision Framing, Subject Cutout, Bangla NER & Feed Intelligence', () => {
    it('detects subject focal point in upper-right portrait region via saliency vision', () => {
        const w = 40;
        const h = 40;
        const rgba = new Uint8ClampedArray(w * h * 4);
        // Fill flat dark background
        for (let i = 0; i < w * h; i++) {
            rgba[i * 4] = 20;
            rgba[i * 4 + 1] = 24;
            rgba[i * 4 + 2] = 35;
            rgba[i * 4 + 3] = 255;
        }
        // Paint a high-contrast skin-tone face patch in upper-right quadrant (x: 24..34, y: 6..16)
        for (let y = 6; y < 16; y++) {
            for (let x = 24; x < 34; x++) {
                const p = (y * w + x) * 4;
                rgba[p] = 215;
                rgba[p + 1] = 160;
                rgba[p + 2] = 125;
                rgba[p + 3] = 255;
            }
        }

        const res = analyzeImageSaliencyPixels(rgba, w, h);
        expect(res.focalX).toBeGreaterThan(0.55);
        expect(res.focalY).toBeLessThan(0.45);
    });

    it('separates uniform backdrop from foreground subject in subject cutout alpha mask', () => {
        const w = 32;
        const h = 32;
        const rgba = new Uint8ClampedArray(w * h * 4);
        // Uniform light-blue sky backdrop
        for (let i = 0; i < w * h; i++) {
            rgba[i * 4] = 190;
            rgba[i * 4 + 1] = 215;
            rgba[i * 4 + 2] = 240;
            rgba[i * 4 + 3] = 255;
        }
        // Dark red foreground subject block in lower center
        for (let y = 10; y < 32; y++) {
            for (let x = 10; x < 22; x++) {
                const p = (y * w + x) * 4;
                rgba[p] = 140;
                rgba[p + 1] = 25;
                rgba[p + 2] = 30;
                rgba[p + 3] = 255;
            }
        }

        const { alpha, foregroundRatio } = computeSubjectAlphaMask(rgba, w, h);
        // Top-left sky pixel should be transparent (0)
        expect(alpha[0]).toBe(0);
        // Center subject pixel should remain opaque (255)
        expect(alpha[20 * w + 16]).toBe(255);
        expect(foregroundRatio).toBeGreaterThan(0.15);
        expect(foregroundRatio).toBeLessThan(0.75);
    });

    it('extracts multi-word Bangla named entities (NER) instead of fragmented words', () => {
        const headlines: Partial<NewsArticle>[] = [
            { title: 'নির্বাচন কমিশনের নতুন রোডম্যাপ ঘোষণা করেছে কমিশন' },
            { title: 'আগামী সপ্তাহে নির্বাচন কমিশন জরুরি বৈঠক ডেকেছে' },
            { title: 'বাংলাদেশ ব্যাংক সুদের হার অপরিবর্তিত রাখল' },
            { title: 'রিজার্ভ বাড়াতে বাংলাদেশ ব্যাংকের নতুন নির্দেশনা' },
            { title: 'ড. মুহাম্মদ ইউনূস জাতিসংঘের সম্মেলনে ভাষণ দেবেন' },
            { title: 'জাতিসংঘের মহাসচিবের সঙ্গে ড. মুহাম্মদ ইউনূসের বৈঠক' },
        ];

        const entities = extractTrendingEntities(headlines, 6);
        const texts = entities.map((e) => e.text);
        expect(texts).toContain('নির্বাচন কমিশন');
        expect(texts).toContain('বাংলাদেশ ব্যাংক');
        expect(entities.some((e) => e.type === 'org')).toBe(true);
    });

    it('detects clickbait headlines and classifies distressing vs uplifting mood for Calm Mode', () => {
        const clickbait = analyzeArticleIntelligence({
            title: 'ভিডিও ভাইরাল!! জানলে অবাক হবেন কী ঘটল মাঝরাতে?!',
        });
        expect(clickbait.isClickbait).toBe(true);
        expect(clickbait.clickbaitReasons.length).toBeGreaterThan(0);

        const distressing = analyzeArticleIntelligence({
            title: 'মর্মান্তিক সড়ক দুর্ঘটনায় ও বিস্ফোরণে ৫ জন নিহত, আহত ২০',
        });
        expect(distressing.mood).toBe('distressing');
        expect(distressing.sentiment).toBe('negative');

        const uplifting = analyzeArticleIntelligence({
            title: 'ঐতিহাসিক জয়লাভ ও স্বর্ণপদক অর্জনে দেশের গর্ব, সর্বত্র উৎসব',
        });
        expect(uplifting.mood).toBe('uplifting');
        expect(uplifting.sentiment).toBe('positive');
    });
});
