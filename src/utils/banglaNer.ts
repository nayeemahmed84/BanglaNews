/**
 * On-Device Bangla & English Named Entity Extraction (NER) for Trending Topics (Pillar 4)
 *
 * Replaces noisy single-word frequency counts with clean multi-word entity phrases
 * (People, Organizations, Locations, and Events) using:
 *  - Bangla honorific/title boundary patterns (ড., শেখ, প্রধান উপদেষ্টা, বিচারপতি...)
 *  - Curated institutional & geopolitical multi-word phrase matchers
 *  - Morphological inflection canonicalization (বাংলাদেশের -> বাংলাদেশ)
 *  - Bigram/Trigram collocation scoring across the feed corpus
 */

import type { NewsArticle } from '../types/index.js';

export type EntityType = 'person' | 'org' | 'location' | 'event' | 'topic';

export interface TrendingEntity {
    text: string;
    type: EntityType;
    count: number;
}

const HONORIFIC_PREFIXES = new Set([
    'ড.', 'ডক্টর', 'অধ্যাপক', 'প্রফেসর', 'বিচারপতি', 'জেনারেল', 'ব্রিগেডিয়ার',
    'শেখ', 'বেগম', 'মোহাম্মদ', 'মোঃ', 'মুহাম্মদ', 'সৈয়দ', 'ব্যারিস্টার',
    'প্রধান', 'প্রধানমন্ত্রী', 'রাষ্ট্রপতি', 'উপদেষ্টা', 'মন্ত্রী', 'সচিব',
    'dr.', 'prof.', 'president', 'pm', 'justice', 'sheikh',
]);

const KNOWN_ORGS: readonly string[] = [
    'বাংলাদেশ ব্যাংক', 'নির্বাচন কমিশন', 'সুপ্রিম কোর্ট', 'হাইকোর্ট', 'দুদক',
    'বিজিবি', 'র‍্যাব', 'বিটিআরসি', 'এনবিআর', 'বিসিবি', 'বাফুফে', 'আইসিসি',
    'ফিফা', 'জাতিসংঘ', 'বিশ্বব্যাংক', 'আইএমএফ', 'ইউরোপীয় ইউনিয়ন', 'ন্যাটো',
    'বিএনপি', 'জামায়াত', 'আওয়ামী লীগ', 'এনসিপি', 'ঢাকা বিশ্ববিদ্যালয়',
    'বুয়েট', 'মেট্রোরেল', 'বিমান বাংলাদেশ', 'ফায়ার সার্ভিস', 'আবহাওয়া অফিস',
    'ওপেনএআই', 'গুগল', 'মাইক্রোসফট', 'স্টারলিংক', 'বাজুস', 'ডিএসই',
];

const KNOWN_LOCATIONS: readonly string[] = [
    'চট্টগ্রাম', 'সিলেট', 'রাজশাহী', 'খুলনা', 'বরিশাল', 'রংপুর', 'ময়মনসিংহ',
    'কক্সবাজার', 'সুন্দরবন', 'পদ্মা সেতু', 'সেন্টমার্টিন', 'গাজীপুর', 'নারায়ণগঞ্জ',
    'ফিলিস্তিন', 'গাজা', 'ইসরায়েল', 'ইরান', 'যুক্তরাষ্ট্র', 'ভারত', 'পাকিস্তান',
    'চীন', 'রাশিয়া', 'ইউক্রেন', 'মিয়ানমার', 'পশ্চিমবঙ্গ', 'কলকাতা', 'দিল্লি',
    'ওয়াশিংটন', 'লন্ডন', 'মধ্যপ্রাচ্য',
];

const KNOWN_EVENTS: readonly string[] = [
    'বিশ্বকাপ', 'বিপিএল', 'আইপিএল', 'বইমেলা', 'বাজেট', 'মুদ্রাস্ফীতি',
    'তাপপ্রবাহ', 'শৈত্যপ্রবাহ', 'ঘূর্ণিঝড়', 'বন্যা', 'ডেঙ্গু', 'লোডশেডিং',
    'যুদ্ধবিরতি', 'ভূমিকম্প', 'জাতীয় নির্বাচন', 'সড়ক দুর্ঘটনা',
];

const NER_STOP_WORDS = new Set([
    'ও', 'এবং', 'কিন্তু', 'অথবা', 'তবে', 'তাই', 'যদি', 'জন্য', 'কারণে', 'দ্বারা',
    'থেকে', 'চেয়ে', 'চেয়ে', 'পর', 'পরে', 'আগে', 'উপর', 'উপরে', 'নিচে', 'মধ্যে',
    'কাছে', 'দিকে', 'পাশে', 'সাথে', 'সঙ্গে', 'নিয়ে', 'নিয়ে', 'দিয়ে', 'দিয়ে',
    'হয়ে', 'হয়ে', 'করে', 'করেছে', 'করেছেন', 'করেন', 'করছে', 'করল', 'করা',
    'হলো', 'হল', 'হয়', 'হয়', 'হয়েছে', 'হয়েছে', 'হচ্ছে', 'হবে', 'হতে', 'আছে',
    'নেই', 'ছিল', 'ছিলেন', 'থাকবে', 'থাকে', 'নয়', 'নয়', 'না', 'নি', 'এই', 'ওই',
    'সেই', 'সব', 'সকল', 'কিছু', 'অনেক', 'আরও', 'আরো', 'এক', 'একটি', 'একজন',
    'কোনো', 'কোন', 'কি', 'কী', 'কেন', 'কিভাবে', 'কীভাবে', 'কবে', 'কোথায়', 'কে',
    'যে', 'যা', 'যিনি', 'যারা', 'যার', 'তার', 'তাঁর', 'তাদের', 'আমার', 'আমাদের',
    'তারা', 'তিনি', 'সে', 'এটা', 'এটি', 'বলা', 'বলে', 'বলেন', 'বলেছেন', 'জানান',
    'জানিয়েছেন', 'জানালেন', 'গেছে', 'গেল', 'যাবে', 'যায়', 'যায়', 'আজ', 'কাল',
    'গতকাল', 'আগামীকাল', 'এখন', 'ভিডিও', 'ছবি', 'লাইভ', 'খবর', 'সংবাদ', 'আপডেট',
    'বিস্তারিত', 'সর্বশেষ', 'ব্রেকিং', 'প্রতিবেদন', 'বাংলাদেশ', 'ঢাকা', 'দেশ',
    'নতুন', 'বছর', 'দিন', 'মাস', 'সময়', 'সময়', 'শুরু', 'শেষ', 'প্রথম', 'দ্বিতীয়',
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
    'has', 'have', 'had', 'not', 'but', 'will', 'can', 'into', 'over', 'after',
    'says', 'said', 'new', 'news', 'live', 'report', 'update', 'bangladesh', 'dhaka',
]);

const CANONICAL_SUFFIXES = [
    'গুলোর', 'গুলোতে', 'দেরকে', 'টিকে', 'টিতে', 'য়ের', 'এর', 'ের',
    'কে', 'তে', 'য়ে', 'রা', 'টা', 'টি', 'য়', 'র', 'ে',
];

function canonicalizeEntityToken(raw: string): string {
    const clean = raw.normalize('NFC').replace(/^[‘’'"“”([{-]+|[‘’'"“”)\]},।!?;:-]+$/g, '').trim();
    if (!clean) return '';
    if (!/[\u0980-\u09FF]/.test(clean) || clean.length < 4) return clean;
    // Do not strip suffixes from exact known phrases/tokens
    if (KNOWN_LOCATIONS.includes(clean) || KNOWN_ORGS.includes(clean) || KNOWN_EVENTS.includes(clean)) {
        return clean;
    }
    for (const suffix of CANONICAL_SUFFIXES) {
        if (clean.endsWith(suffix) && clean.length - suffix.length >= 3) {
            const candidate = clean.slice(0, -suffix.length);
            if (
                KNOWN_LOCATIONS.includes(candidate) ||
                KNOWN_ORGS.includes(candidate) ||
                KNOWN_EVENTS.includes(candidate)
            ) {
                return candidate;
            }
            // Strip genitive/locative endings safely (-এর, -ের, -কে, -তে)
            if (['য়ের', 'এর', 'ের', 'কে', 'তে', 'দের'].includes(suffix)) {
                return candidate;
            }
        }
    }
    return clean;
}

function classifyEntity(phrase: string): EntityType {
    const norm = phrase.normalize('NFC');
    if (KNOWN_ORGS.some((o) => norm === o || norm.includes(o))) return 'org';
    if (KNOWN_LOCATIONS.some((l) => norm === l)) return 'location';
    if (KNOWN_EVENTS.some((e) => norm === e || norm.includes(e))) return 'event';
    const firstWord = norm.split(/\s+/)[0]?.toLowerCase() ?? '';
    if (HONORIFIC_PREFIXES.has(firstWord)) return 'person';
    if (/(কমিশন|ব্যাংক|কোর্ট|বিশ্ববিদ্যালয়|মন্ত্রণালয়|বাহিনী|সার্ভিস|দল|লীগ|পার্টি)$/.test(norm)) {
        return 'org';
    }
    return 'topic';
}

/**
 * Extracts ranked, deduplicated multi-word Bangla & English trending entities from headlines.
 */
export function extractTrendingEntities(
    articles: Array<Partial<NewsArticle>> | null | undefined,
    limit: number = 8
): TrendingEntity[] {
    if (!articles || articles.length === 0) return [];

    const phraseCounts = new Map<string, { display: string; type: EntityType; count: number; articleIds: Set<number> }>();

    const recordHit = (key: string, display: string, type: EntityType, articleIdx: number, weight = 1) => {
        if (!key || key.length < 2) return;
        const entry = phraseCounts.get(key);
        if (entry) {
            if (!entry.articleIds.has(articleIdx)) {
                entry.articleIds.add(articleIdx);
                entry.count += weight;
            }
        } else {
            phraseCounts.set(key, {
                display,
                type,
                count: weight,
                articleIds: new Set([articleIdx]),
            });
        }
    };

    const allKnownPhrases: Array<{ phrase: string; type: EntityType }> = [
        ...KNOWN_ORGS.map((phrase) => ({ phrase, type: 'org' as const })),
        ...KNOWN_EVENTS.map((phrase) => ({ phrase, type: 'event' as const })),
        ...KNOWN_LOCATIONS.map((phrase) => ({ phrase, type: 'location' as const })),
    ];

    articles.forEach((article, articleIdx) => {
        const rawTitle = (article?.title || '').normalize('NFC').trim();
        if (!rawTitle) return;

        // 1. Direct known multi-word & named entity matching (high precision)
        for (const { phrase, type } of allKnownPhrases) {
            if (rawTitle.includes(phrase)) {
                recordHit(phrase, phrase, type, articleIdx, 1.35);
            }
        }

        // 2. Tokenize title for honorific person spans + clean noun bigrams + salient single terms
        const cleanedTitle = rawTitle
            .replace(/[।\-,|!?"'`:;()[\]{}“”‘’]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const rawTokens = cleanedTitle.split(' ').filter(Boolean);

        // Detect honorific person spans (e.g., "ড. মুহাম্মদ ইউনূস", "প্রধান উপদেষ্টা")
        for (let i = 0; i < rawTokens.length - 1; i++) {
            const firstLower = rawTokens[i].toLowerCase();
            if (HONORIFIC_PREFIXES.has(firstLower)) {
                const next1 = canonicalizeEntityToken(rawTokens[i + 1]);
                if (next1 && !NER_STOP_WORDS.has(next1.toLowerCase()) && !/^[০-৯0-9]+$/.test(next1)) {
                    const next2 =
                        i + 2 < rawTokens.length ? canonicalizeEntityToken(rawTokens[i + 2]) : '';
                    const useThree =
                        next2 &&
                        next2.length >= 3 &&
                        !NER_STOP_WORDS.has(next2.toLowerCase()) &&
                        !/^[০-৯0-9]+$/.test(next2) &&
                        (firstLower === 'ড.' || firstLower === 'মোহাম্মদ' || firstLower === 'মুহাম্মদ');
                    const span = useThree
                        ? `${rawTokens[i]} ${next1} ${next2}`
                        : `${rawTokens[i]} ${next1}`;
                    recordHit(span.toLowerCase(), span, 'person', articleIdx, 1.4);
                }
            }
        }

        // Clean tokens for bigrams & unigrams
        const cleanTokens: string[] = [];
        for (const tok of rawTokens) {
            const canon = canonicalizeEntityToken(tok);
            const lower = canon.toLowerCase();
            if (canon.length < 3 || NER_STOP_WORDS.has(lower) || /^[০-৯0-9]+$/.test(canon)) {
                cleanTokens.push(''); // boundary break so non-adjacent words don't glue into fake bigrams
                continue;
            }
            cleanTokens.push(canon);
            recordHit(lower, canon, classifyEntity(canon), articleIdx, 1);
        }

        // Adjacent meaningful bigrams (captures emerging events/entities not in static dictionary)
        for (let i = 0; i < cleanTokens.length - 1; i++) {
            const a = cleanTokens[i];
            const b = cleanTokens[i + 1];
            if (!a || !b || a === b) continue;
            const phrase = `${a} ${b}`;
            recordHit(phrase.toLowerCase(), phrase, classifyEntity(phrase), articleIdx, 1.3);
        }
    });

    // Keep candidates appearing in at least 2 distinct articles
    const candidates = Array.from(phraseCounts.values())
        .filter((item) => item.articleIds.size >= 2)
        .sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            // Prefer multi-word entities over single-word fragments on ties
            const aWords = a.display.split(' ').length;
            const bWords = b.display.split(' ').length;
            if (bWords !== aWords) return bWords - aWords;
            return b.display.length - a.display.length;
        });

    // Deduplicate overlapping substrings (e.g., keep "নির্বাচন কমিশন", drop redundant "কমিশন")
    const selected: TrendingEntity[] = [];
    for (const item of candidates) {
        const lower = item.display.toLowerCase();
        const isRedundant = selected.some((existing) => {
            const exLower = existing.text.toLowerCase();
            return exLower.includes(lower) || lower.includes(exLower);
        });
        if (isRedundant) continue;

        selected.push({
            text: item.display,
            type: item.type,
            count: item.articleIds.size,
        });
        if (selected.length >= limit) break;
    }

    return selected;
}
