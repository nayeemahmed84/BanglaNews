/**
 * On-Device Clickbait Detector & Nuanced Tone/Mood Classifier (Pillar 4)
 *
 * Analyzes Bangla & English headlines and leads locally (<0.2ms per article) to:
 *  1. Flag clickbait / sensationalist curiosity-gap headlines
 *  2. Classify nuanced news mood (`uplifting` | `informative` | `distressing`) for Calm Mode filtering
 */

import type { NewsArticle } from '../types/index.js';

export type ArticleMood = 'uplifting' | 'informative' | 'distressing';

export interface ArticleIntelligence {
    mood: ArticleMood;
    sentiment: 'positive' | 'neutral' | 'negative';
    clickbaitScore: number; // 0..1
    isClickbait: boolean;
    clickbaitReasons: string[];
}

const CLICKBAIT_PATTERNS: Array<{ re: RegExp; weight: number; reason: string }> = [
    { re: /জানলে\s+অবাক|অবাক\s+হবেন|চমকে\s+উঠবেন|বিস্মিত\s+হবেন/i, weight: 0.55, reason: 'অতিরঞ্জিত কৌতূহল' },
    { re: /ভিডিও\s+ভাইরাল|ভাইরাল\s+ভিডিও|নেটদুনিয়ায়\s+তোলপাড়|তোলপাড়\s+সৃষ্টি/i, weight: 0.45, reason: 'ভাইরাল ফ্রেমিং' },
    { re: /দেখুন\s+কী\s+ঘটল|জেনে\s+নিন\s+কেন|যে\s+কারণে\s+সবাই|কী\s+করলেন\s+তিনি/i, weight: 0.42, reason: 'তথ্য গোপন শিরোনাম' },
    { re: /যা\s+বললেন|যা\s+জানালেন|যা\s+ঘটল\s*$/i, weight: 0.34, reason: 'অসম্পূর্ণ শিরোনাম' },
    { re: /রাতারাতি|অবিশ্বাস্য|ভয়ংকর\s+সত্য|গোপন\s+তথ্য\s+ফাঁস/i, weight: 0.38, reason: 'অতিশয়োক্তি' },
    { re: /you\s+won't\s+believe|shocking\s+truth|what\s+happened\s+next|goes\s+viral|mind[\s-]blowing/i, weight: 0.55, reason: 'Sensational headline' },
    { re: /[!?]{2,}|\?!|!\?/g, weight: 0.32, reason: 'অতিরিক্ত বিরামচিহ্ন' },
];

const UPLIFTING_TERMS: Array<[string, number]> = [
    ['জয়', 2], ['জয়লাভ', 2.5], ['সাফল্য', 2.5], ['স্বর্ণপদক', 3], ['চ্যাম্পিয়ন', 2.5],
    ['উন্নয়ন', 1.8], ['রেকর্ড', 1.8], ['স্বস্তি', 2.2], ['পুরস্কার', 2.2], ['সম্মাননা', 2.2],
    ['উদ্বোধন', 1.6], ['আবিষ্কার', 2.2], ['সফল', 2], ['উৎসব', 2], ['প্রশংসা', 2],
    ['গর্ব', 2], ['ইতিবাচক', 2], ['অগ্রগতি', 2], ['বিনামূল্যে', 1.6], ['শান্তি', 2],
    ['victory', 2.5], ['win', 1.8], ['success', 2.2], ['award', 2], ['breakthrough', 2.5], ['relief', 2],
];

const DISTRESSING_TERMS: Array<[string, number]> = [
    ['খুন', 3.2], ['হত্যা', 3.2], ['নৃশংস', 3.5], ['ধর্ষণ', 3.8], ['গণধর্ষণ', 4],
    ['নিহত', 3], ['মৃত্যু', 2.4], ['লাশ', 3.2], ['মরদেহ', 3], ['আত্মহত্যা', 3.8],
    ['হামলা', 2.6], ['বিস্ফোরণ', 3], ['অগ্নিকাণ্ড', 2.6], ['দগ্ধ', 3], ['দুর্ঘটনা', 2.4],
    ['সংঘর্ষ', 2.6], ['গুলিবিদ্ধ', 3.4], ['রক্তাক্ত', 3.5], ['নির্যাতন', 3], ['অপহরণ', 2.8],
    ['গুম', 3], ['সন্ত্রাসী', 2.8], ['বোমা', 3], ['ছুরিকাঘাত', 3.2], ['যুদ্ধ', 2.2],
    ['ধ্বংসস্তূপ', 2.8], ['শোক', 2], ['আহত', 1.8], ['নিখোঁজ', 2],
    ['murder', 3.2], ['killed', 2.8], ['rape', 3.8], ['massacre', 4], ['explosion', 3],
    ['suicide', 3.8], ['brutal', 3], ['deadly', 2.8], ['crash', 2.2], ['attack', 2.4],
];

const NEGATIVE_NON_VIOLENT_TERMS: Array<[string, number]> = [
    ['দুর্নীতি', 1.4], ['অভিযোগ', 1.2], ['ক্ষতি', 1.4], ['সংকট', 1.5],
    ['লোডশেডিং', 1.4], ['মূল্যবৃদ্ধি', 1.4], ['জলাবদ্ধতা', 1.4], ['যানজট', 1.2],
    ['গ্রেপ্তার', 1.5], ['গ্রেফতার', 1.5], ['মামলা', 1.2],
];

export function analyzeArticleIntelligence(
    article: Partial<Pick<NewsArticle, 'title' | 'shortContent' | 'summary' | 'content'>> | string
): ArticleIntelligence {
    const title = typeof article === 'string' ? article : String(article?.title || '');
    const lead =
        typeof article === 'string'
            ? ''
            : String(article?.summary || article?.shortContent || article?.content || '')
                  .replace(/<[^>]+>/g, ' ')
                  .slice(0, 320);

    const normTitle = title.normalize('NFC').trim();
    const combined = `${normTitle} ${lead.normalize('NFC')}`.toLowerCase();

    // 1. Clickbait detection on headline
    let cbScore = 0;
    const reasons: string[] = [];
    for (const rule of CLICKBAIT_PATTERNS) {
        if (rule.re.test(normTitle)) {
            cbScore += rule.weight;
            reasons.push(rule.reason);
        }
    }

    // All-caps sensational English headline check
    const latinWords = normTitle.match(/\b[A-Z]{4,}\b/g) || [];
    if (latinWords.length >= 3) {
        cbScore += 0.3;
        reasons.push('ALL-CAPS শিরোনাম');
    }

    const clickbaitScore = Math.min(1, Number(cbScore.toFixed(2)));
    const isClickbait = clickbaitScore >= 0.4;

    // 2. Nuanced mood & sentiment scoring
    let upliftingScore = 0;
    let distressingScore = 0;
    let mildNegativeScore = 0;

    for (const [term, weight] of UPLIFTING_TERMS) {
        if (combined.includes(term)) upliftingScore += weight;
    }
    for (const [term, weight] of DISTRESSING_TERMS) {
        if (combined.includes(term)) {
            // Headline matches weigh more heavily than body mentions
            const boost = normTitle.toLowerCase().includes(term) ? 1.35 : 0.75;
            distressingScore += weight * boost;
        }
    }
    for (const [term, weight] of NEGATIVE_NON_VIOLENT_TERMS) {
        if (combined.includes(term)) mildNegativeScore += weight;
    }

    let mood: ArticleMood = 'informative';
    if (distressingScore >= 2.8) {
        mood = 'distressing';
    } else if (upliftingScore >= 2.2 && upliftingScore > distressingScore + 1) {
        mood = 'uplifting';
    }

    let sentiment: 'positive' | 'neutral' | 'negative' = 'neutral';
    const totalNeg = distressingScore + mildNegativeScore;
    if (totalNeg >= 2.0 && totalNeg > upliftingScore) {
        sentiment = 'negative';
    } else if (upliftingScore >= 2.0 && upliftingScore > totalNeg) {
        sentiment = 'positive';
    }

    return {
        mood,
        sentiment,
        clickbaitScore,
        isClickbait,
        clickbaitReasons: Array.from(new Set(reasons)),
    };
}
