// Intelligent Article Cleaner & Readability Engine
//
// Multi-layer intelligence for Bangla & English news articles (100% local, offline, < 5ms):
// 1. Cross-Article Boilerplate Fingerprinting (`hashArticleBlock` + `learnedHashes`):
//    Matches normalized block hashes learned across 3+ distinct articles from the same source.
// 2. News vs. Non-News Classifier + Main Prose Island (`classifyTextBlock`, `scoreJournalisticProse`,
//    `stripBoilerplateBlocksFromRoot`, `trimToMainProseIsland`):
//    Balances negative boilerplate signals against positive journalistic prose signals,
//    with adjacent-cluster reinforcement and leading/trailing chrome trimming.
// 3. Inline & Trailing Noise Surgery + Dateline Styling (`cleanInlineNoiseInRoot`):
//    Strips glued reporter initials, inline "Read More" tails, and redundant desk prefixes;
//    cleanly formats city datelines like print journalism.
// 4. Title-Echo & Duplicate Paragraph Deduplication (`deduplicateBlocksInRoot`):
//    Removes repeated headlines and near-identical duplicate paragraphs.
// 5. DOM-Aware Smart Paragraph Chunking & Visual Readability (`formatArticleHtmlForReadability`):
//    Splits long walls-of-text <p> elements (even those containing <a>, <strong>, <em>)
//    into scannable 2-sentence / ~280-char chunks, styles the lead paragraph, and promotes
//    standalone direct quotes into clean blockquotes.

// Normalize Bengali text across NFC/NFD composition differences (ড়, ঢ়, য়) and zero-width chars
export const normalizeBanglaText = (str: unknown): string =>
    String(str || '')
        .normalize('NFC')
        .replace(/\u09A1\u09BC/g, '\u09DC')
        .replace(/\u09A2\u09BC/g, '\u09DD')
        .replace(/\u09AF\u09BC/g, '\u09DF')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

export const stripHtmlTags = (html: unknown): string =>
    normalizeBanglaText(String(html || '').replace(/<[^>]+>/g, ' '));

const BANGLA_MONTHS_REGEX = /(?:জানুয়া?রি|জানু|ফেব্রুয়া?রি|ফেব্রু|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর|বৈশাখ|জ্যৈষ্ঠ|আষাঢ়|শ্রাবণ|ভাদ্র|আশ্বিন|কার্তিক|অগ্রহায়ণ|পৌষ|মাঘ|ফাল্গুন|চৈত্র)/g;
const ENGLISH_MONTHS_REGEX = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/gi;
const WEEKDAYS_REGEX = /(?:শনিবার|রবিবার|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার|\b(?:saturday|sunday|monday|tuesday|wednesday|thursday|friday|sat|sun|mon|tue|wed|thu|fri)\b)/gi;

/**
 * Deterministic 64-bit hex fingerprint (double FNV-1a) for cross-article boilerplate detection.
 * Normalizes digits, dates, months, weekdays, URLs, emails, and handles so rotating
 * timestamps ("প্রকাশিত: ০২ ডিসেম্বর ২০২৬" vs "প্রকাশিত: ০৫ জানুয়ারি ২০২৭") and copyright
 * banners produce the exact same fingerprint across articles.
 */
export const hashArticleBlock = (rawText: unknown): string => {
    const canonical = normalizeBanglaText(rawText)
        .toLowerCase()
        .replace(/https?:\/\/\S+|www\.\S+/gi, ' #url# ')
        .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, ' #email# ')
        .replace(/@[a-z0-9_]{2,}/gi, ' #handle# ')
        .replace(BANGLA_MONTHS_REGEX, ' #month# ')
        .replace(ENGLISH_MONTHS_REGEX, ' #month# ')
        .replace(WEEKDAYS_REGEX, ' #day# ')
        .replace(/[0-9০-৯]+/g, '#')
        .replace(/[^\u0980-\u09FFa-z#]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (canonical.length < 12) return '';

    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < canonical.length; i++) {
        const ch = canonical.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= ch;
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
};

/**
 * Extract normalized leaf block texts from raw HTML for cross-article fingerprint learning.
 */
export const extractFingerprintableBlocks = (html: unknown): string[] => {
    if (!html || typeof html !== 'string') return [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const root = doc.body;
    if (!root) return [];

    const blocks: string[] = [];
    const elements = Array.from(root.querySelectorAll('p, div, li, blockquote, address, footer, aside'));
    for (const el of elements) {
        if (el.querySelector('img, video, audio, table, figure')) continue;
        const hasNestedBlocks = Array.from(el.querySelectorAll('p, div, blockquote, ul, ol, section'))
            .some((child) => normalizeBanglaText(child.textContent).length > 15);
        if (hasNestedBlocks) continue;
        const text = normalizeBanglaText(el.textContent);
        if (text.length >= 12 && text.length <= 600) {
            blocks.push(text);
        }
    }
    return blocks;
};

/**
 * Per-source adaptive memory loaded from SQLite (`source_block_fingerprints` + `source_cleaner_patterns`).
 * Gets smarter every time a new article loads or the cleaner encounters unusual elements.
 */
export interface LearnedCleanerProfile {
    learnedHashes: Set<string>;
    learnedSelectors: Set<string>;
    learnedMediaUrls: Set<string>;
    learnedPrefixes: Set<string>;
    learnedSuffixes: Set<string>;
    learnedLeadingSymbols: Set<string>;
    userNoisePatterns: Set<string>;
}

export interface CleanerObservation {
    blockTexts: string[];
    suspectBlockTexts: string[];
    removedSelectors: string[];
    bodyMediaUrls: string[];
    inlinePrefixCandidates: string[];
    inlineSuffixCandidates: string[];
    leadingSymbolCandidates: string[];
}

export const createEmptyLearnedProfile = (): LearnedCleanerProfile => ({
    learnedHashes: new Set(),
    learnedSelectors: new Set(),
    learnedMediaUrls: new Set(),
    learnedPrefixes: new Set(),
    learnedSuffixes: new Set(),
    learnedLeadingSymbols: new Set(),
    userNoisePatterns: new Set(),
});

export const createEmptyCleanerObservation = (): CleanerObservation => ({
    blockTexts: [],
    suspectBlockTexts: [],
    removedSelectors: [],
    bodyMediaUrls: [],
    inlinePrefixCandidates: [],
    inlineSuffixCandidates: [],
    leadingSymbolCandidates: [],
});

/**
 * Normalize an in-body media URL (origin + pathname, lowercase host) for cross-article
 * recurring banner/ad/badge learning. Ignores data URIs and invalid URLs.
 */
export const normalizeMediaUrlForLearning = (rawSrc: unknown): string => {
    const src = String(rawSrc || '').trim();
    if (!src || src.startsWith('data:') || src.startsWith('blob:')) return '';
    try {
        const parsed = new URL(src);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        const host = parsed.hostname.toLowerCase();
        const path = parsed.pathname.replace(/\/+$/, '');
        if (!host || !path || path === '/') return '';
        return `${host}${path}`;
    } catch {
        return '';
    }
};

// Generic layout/utility/content tokens that must NEVER be learned as noise selectors
const GENERIC_SELECTOR_TOKEN_REGEX = /^(?:flex|grid|block|inline|inline-block|inline-flex|hidden|relative|absolute|fixed|sticky|static|container|wrapper|inner|outer|row|col|column|columns|main|body|article|content|post|entry|story|news|detail|details|description|text|para|paragraph|section|box|card|item|list|group|media|image|img|photo|figure|caption|title|heading|header|footer|link|btn|button|active|open|show|visible|clearfix|first|last|left|right|center|top|bottom|full|auto|none|bold|italic|small|large|medium|big|dark|light|white|black|gray|grey|red|blue|green|yellow|primary|secondary|default|article-lead-p|article-dateline|article-subheading|article-pullquote)$/i;
const UTILITY_CLASS_PREFIX_REGEX = /^(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|text|bg|border|rounded|shadow|font|leading|tracking|space|gap|items|justify|self|place|overflow|z|opacity|cursor|select|pointer|transition|duration|ease|transform|scale|rotate|translate|col|row|sm|md|lg|xl|2xl|hover|focus|dark|grid-cols|flex)-/i;

/**
 * Extract specific semantic `.class` / `#id` tokens from an unusual/removed DOM element
 * so the cleaner can learn site-specific promo/ad/widget wrappers automatically.
 */
export const extractElementNoiseSelectors = (el: Element | null | undefined): string[] => {
    if (!el || typeof el.getAttribute !== 'function') return [];
    const selectors: string[] = [];

    const id = (el.getAttribute('id') || '').trim();
    if (
        id &&
        id.length >= 4 &&
        id.length <= 64 &&
        /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id) &&
        !/\d{5,}/.test(id) &&
        !GENERIC_SELECTOR_TOKEN_REGEX.test(id)
    ) {
        selectors.push(`#${id}`);
    }

    const classAttr = (el.getAttribute('class') || '').trim();
    if (classAttr) {
        for (const token of classAttr.split(/\s+/)) {
            if (
                token.length < 4 ||
                token.length > 64 ||
                !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(token) ||
                /\d{5,}/.test(token) ||
                GENERIC_SELECTOR_TOKEN_REGEX.test(token) ||
                UTILITY_CLASS_PREFIX_REGEX.test(token)
            ) {
                continue;
            }
            selectors.push(`.${token}`);
        }
    }

    return selectors.slice(0, 4);
};

/**
 * Strip DOM elements matching learned source-specific unusual selectors while
 * strictly protecting genuine journalistic prose from false-positive removal.
 */
export const stripLearnedSelectorsFromRoot = (
    root: Element | null | undefined,
    learnedSelectors: Set<string> | null | undefined
): void => {
    if (!root || !learnedSelectors || learnedSelectors.size === 0) return;

    for (const selector of learnedSelectors) {
        if (!selector || (!selector.startsWith('.') && !selector.startsWith('#'))) continue;
        let matches: Element[] = [];
        try {
            matches = Array.from(root.querySelectorAll(selector));
        } catch {
            continue;
        }
        for (const el of matches) {
            if (!root.contains(el)) continue;
            // Prose safety guard: never strip an element containing multi-paragraph or strong journalistic prose
            const childParagraphs = Array.from(el.querySelectorAll('p'));
            const text = normalizeBanglaText(el.textContent);
            if (childParagraphs.length >= 2 && text.length > 250) continue;
            if (text.length > 220 && scoreJournalisticProse(text) >= 5.0) continue;
            el.remove();
        }
    }
};

/**
 * Strip recurring in-body banner/promo images whose normalized URL has been
 * learned across 3+ distinct articles from the same source.
 */
export const stripLearnedMediaFromRoot = (
    root: Element | null | undefined,
    learnedMediaUrls: Set<string> | null | undefined
): void => {
    if (!root || !learnedMediaUrls || learnedMediaUrls.size === 0) return;

    Array.from(root.querySelectorAll('img')).forEach((img) => {
        if (!root.contains(img)) return;
        const normUrl = normalizeMediaUrlForLearning(img.getAttribute('src'));
        if (!normUrl || !learnedMediaUrls.has(normUrl)) return;
        const wrapper = img.closest('a, figure') || img;
        let parent = wrapper.parentElement;
        wrapper.remove();
        while (parent && parent !== root) {
            if (
                !normalizeBanglaText(parent.textContent) &&
                !parent.querySelector('img, video, audio, table, figure')
            ) {
                const next = parent.parentElement;
                parent.remove();
                parent = next;
            } else {
                break;
            }
        }
    });
};

// --- Weighted Boilerplate / Non-News Signal Definitions ---
const IMPRINT_AND_MASTHEAD_SIGNALS = [
    // Editorial / publisher masthead lines
    { weight: 3, regex: /(?:^|[\s।|,-])(?:প্রধান\s*সম্পাদক|ভারপ্রাপ্ত\s*সম্পাদক|নির্বাহী\s*সম্পাদক|বার্তা\s*সম্পাদক|সম্পাদক\s*ও\s*প্রকাশক|সম্পাদক)\s*:/i },
    { weight: 3, regex: /(?:^|[\s।|,-])(?:প্রকাশক|মুদ্রাকর)\s*:/i },
    { weight: 3, regex: /(?:প্রকাশক\s*কর্তৃক|পক্ষে\s*প্রকাশক|থেকে\s*প্রকাশিত[\s\S]{0,120}থেকে\s*মুদ্রিত|প্রিন্টিং\s*প্রেস\s*থেকে\s*মুদ্রিত|থেকে\s*মুদ্রিত\s*[।.]?)/i },
    { weight: 3, regex: /(?:মিডিয়া|মিডিয়া|প্রাইভেট|বিল্ডার্স|পাবলিকেশন্স|গ্রুপ)\s*লিমিটেডের\s*(?:পক্ষে|একটি\s*(?:প্রকাশনা|প্রতিষ্ঠান))/i },
    { weight: 2.5, regex: /লিমিটেডের\s*একটি\s*(?:প্রকাশনা|প্রতিষ্ঠান)/i },
    { weight: 2.5, regex: /(?:printed\s+(?:by|at)|published\s+by|editor\s*&\s*publisher|acting\s*editor|managing\s*editor)\s*[:\-]?/i },

    // Contact, circulation, phone, fax, email lines
    { weight: 3, regex: /\[email\s*protected\]/i },
    { weight: 2.5, regex: /(?:^|[\s।|,-])(?:সার্কুলেশন|বিজ্ঞাপন\s*বিভাগ|বার্তা\s*কক্ষ|বার্তা\s*ও\s*বাণিজ্যিক\s*কার্যালয়|কার্যালয়)\s*:/i },
    { weight: 2, regex: /(?:^|[\s।|,-])(?:ফ্যাক্স|fax)\s*:/i },
    { weight: 2, regex: /(?:^|[\s।|,-])(?:ই-?মেইল|e-?mail)\s*:/i },
    { weight: 1.5, regex: /(?:^|[\s।|,-])(?:ফোন|টেলিফোন|মোবাইল|হটলাইন|phone|tel|hotline)\s*:/i },
    { weight: 2, regex: /(?:[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i },

    // Copyright, legal & site tagline boilerplate
    { weight: 3.5, regex: /সর্বস্বত্ব\s*সংরক্ষিত/i },
    { weight: 3.5, regex: /all\s*rights?\s*reserved/i },
    { weight: 3, regex: /©\s*[০-৯0-9]{4}|কপিরাইট\s*©?/i },
    { weight: 2.5, regex: /বস্তুনিষ্ঠ\s*সংবাদের\s*অনলাইন\s*ঠিকানা/i },
    { weight: 2.5, regex: /পাঠকপ্রিয়\s*অনলাইন\s*নিউজ\s*পোর্টাল/i },
    { weight: 2.5, regex: /(?:গোপনীয়তা\s*নীতি|ব্যবহারের\s*শর্তাবলি|privacy\s*policy|terms\s*(?:of\s*use|and\s*conditions))/i },
    { weight: 2, regex: /(?:প্রকাশিত\s*মতামত\s*লেখকের\s*নিজস্ব|সম্পাদকীয়\s*নীতির\s*প্রতিফলন\s*নয়)/i },

    // Social, app download & engagement CTAs
    { weight: 3, regex: /অ্যাপ\s*ডাউনলোড\s*করুন|download\s*(?:our|the)\s*app/i },
    { weight: 3, regex: /(?:ইউটিউব\s*চ্যানেল\s*সাবস্ক্রাইব|subscribe\s*to\s*our\s*(?:youtube\s*)?channel)/i },
    { weight: 3, regex: /(?:হোয়াটসঅ্যাপ\s*চ্যানেল|whatsapp\s*channel|টেলিগ্রাম\s*চ্যানেল|telegram\s*channel|গুগল\s*নিউজে\s*ফলো\s*করুন|follow\s*us\s*on\s*(?:google\s*news|whatsapp|facebook|instagram|telegram|twitter|x))/i },
    { weight: 2.5, regex: /(?:সর্বশেষ\s*খবর\s*পেতে\s*(?:ফলো|লাইক|যুক্ত)|ফেসবুক\s*পেজে\s*লাইক|এই\s*খবরটি\s*শেয়ার\s*করুন|কম\s*ডেটা\s*ব্যবহার\s*করতে|ইনস্টাগ্রামে\s*ফলো)/i },
    { weight: 2.5, regex: /(?:নিউজলেটার\s*সাবস্ক্রাইব|sign\s*up\s*for\s*(?:our\s*)?newsletter|subscribe\s*to\s*(?:our\s*)?newsletter)/i },

    // Paywall, subscription, login, comment & cookie/consent chrome
    { weight: 3, regex: /(?:প\u09DCতে\s*সাবস্ক্রাইব|ফ্রি\s*রেজিস্ট্রেশন|সাবস্ক্রাইব\s*করুন\s*$|subscribe\s*to\s*(?:read|continue)|already\s*a\s*subscriber|unlock\s*full\s*access|support\s*independent\s*journalism|create\s*a\s*free\s*account)/i },
    { weight: 3, regex: /(?:কুকিজ\s*ব্যবহার|we\s*use\s*cookies|accept\s*(?:all\s*)?cookies|cookie\s*policy|enable\s*javascript|your\s*browser\s*does\s*not\s*support)/i },
    { weight: 2.5, regex: /(?:মন্তব্য\s*(?:করুন|লিখুন|দিন)|কোনো\s*মন্তব্য\s*নেই|মন্তব্য\s*করতে\s*লগইন|leave\s*a\s*comment|be\s*the\s*first\s*to\s*comment|login\s*to\s*comment|sign\s*in\s*to\s*(?:comment|continue))/i },
    { weight: 2.5, regex: /(?:শেয়ার\s*করুন|লিংক\s*কপি|কপি\s*লিংক|প্রিন্ট\s*করুন|ফন্ট\s*সাইজ|share\s*this\s*(?:article|story|post)|copy\s*link|print\s*this\s*(?:article|page))/i },

    // Editorial disclaimers & syndication notices
    { weight: 2.5, regex: /(?:this\s*article\s*was\s*originally\s*published|republished\s*from|with\s*inputs\s*from\s*(?:agencies|pti|ani|reuters|afp|ap))/i },
];

const PHONE_NUMBER_REGEX = /(?:\+?\s*[৮8]{2}\s*[০0]?\s*[১২৩৪৫৬৭৮৯1-9][\s\-০-৯0-9]{6,13}|(?:^|[^\d০-৯])[০0][১1][৩-৯3-9][\s\-]?[০-৯0-9]{4}[\s\-]?[০-৯0-9]{4}(?:[^\d০-৯]|$))/g;
const ADDRESS_MARKER_REGEX = /(?:সিটি\s*কমপ্লেক্স|রহিম\s*স্কয়ার|সার্কুলার\s*রোড|প্রিন্টিং\s*প্রেস|মতিঝিল|কাওরান\s*বাজার|কারওয়ান\s*বাজার|বসুন্ধরা\s*আবাসিক|সেগুনবাগিচা|নিউমার্কেট|বাণিজ্যিক\s*এলাকা|ঢাকা[\s\-–]*[১০-৯10-9]{4})/gi;
const SHORT_CREDIT_LINE_REGEX = /^(?:(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|ক্রীড়া\s*প্রতিবেদক|বিনোদন\s*ডেস্ক|আন্তর্জাতিক\s*ডেস্ক|ব্যুরো\s*প্রধান|জেলা\s*প্রতিনিধি|উপজেলা\s*প্রতিনিধি|staff\s*correspondent|staff\s*reporter|online\s*desk|news\s*desk|sports\s*desk|entertainment\s*desk|special\s*correspondent)(?:\s*[,।|–-]\s*[\u0980-\u09FF\w.\s]{0,30})?$|[\u0980-\u09FF]{1,5}\s*\/\s*[\u0980-\u09FF]{1,5}(?:\s*\/\s*[\u0980-\u09FF]{1,5})?$|প্রকাশ(?:িত)?\s*:\s*[\u0980-\u09FF০-৯0-9\s,:\-–/|]+$|আপডেট\s*:\s*[\u0980-\u09FF০-৯0-9\s,:\-–/|]+$|হালনাগাদ\s*:\s*[\u0980-\u09FF০-৯0-9\s,:\-–/|]+$|(?:published|updated|last\s*updated)\s*:\s*[\w\s,:\-–/|]+$)/i;
const STANDALONE_AD_LABEL_REGEX = /^(?:[\[\(\-–—•|]*\s*)?(?:বিজ্ঞাপন|advertisement|sponsored(?:\s+content)?|স্পন্সরড|ads?)(?:\s*[:\-–—•|\]\)]*)?$/i;

// Single-paragraph inline "Read More: [Headline]" / "Also read: ..." / "Related: ..." cards
const STANDALONE_READ_MORE_LINE_REGEX = /^(?:আর[োও]\s*প\u09DCুন|এছা\u09DCাও\s*প\u09DCুন|আর[োও]\s*জানুন|আর[োও]\s*দেখুন|সম্পর্কিত\s*(?:সংবাদ|খবর)|সংশ্লিষ্ট\s*(?:সংবাদ|খবর)|read\s*(?:more|also)|also\s*read|see\s*also|related\s*(?:news|story|article|post)?|watch\s*(?:also|more|video|live))\s*[:\-–—]\s*\S+/i;

// Social embed placeholders, loading stubs & reading-time/view-count metadata pills
const EMBED_OR_UI_STUB_REGEX = /^(?:view\s*this\s*post\s*on\s*(?:instagram|facebook|x|twitter|threads)|loading\.{0,3}|লোড\s*হচ্ছে\.{0,3}|ভিডিও\s*দেখুন|আর[োও]\s*ভিডিও|ফটো\s*গ্যালারি|লাইভ\s*দেখুন|watch\s*(?:video|live)|photo\s*gallery|related\s*video|প\u09DCতে\s*সম\u09DF\s*লাগবে\s*[০-৯0-9]+\s*মিনিট|[০-৯0-9]+\s*মিনিট\s*প\u09DCা|[০-৯0-9]+\s*min(?:ute)?s?\s*read|[০-৯0-9.,kKmM]+\s*(?:views|বার\s*পঠিত)|(?:ট্যাগ|বিষ\u09DF|বিভাগ|tags?|topics?|category|filed\s*under)\s*:\s*\S.{0,120})$/i;

// Decorative arrows, pointers, geometric bullets, dingbats, box-drawing, and icon-font PUA glyphs
const DECORATIVE_ARROW_CLASS = '[\\u2190-\\u2199\\u21D0-\\u21D9\\u2794\\u2799-\\u279F\\u27A1-\\u27AF\\u25B6\\u25B8\\u25BA\\u25C0\\u25C2\\u25C4\\u00BB\\u203A]';
const NON_PROSE_SYMBOL_CLASS = '[\\u2190-\\u21FF\\u2500-\\u25FF\\u2600-\\u27BF\\u2B00-\\u2BFF\\uE000-\\uF8FF\\u00BB\\u203A\\u2022\\u00B7]';
const ASCII_SEP_CHAR_CLASS = '[>|*~=/\\\\:;.,।\\-–—+]';
const LEADING_NON_PROSE_RUN_REGEX = new RegExp(
    `^(?:\\s*(?:${NON_PROSE_SYMBOL_CLASS}+(?:\\s*${NON_PROSE_SYMBOL_CLASS}+)*|${ASCII_SEP_CHAR_CLASS}{2,}|${ASCII_SEP_CHAR_CLASS}(?=\\s)))+`
);
const REPEATED_DECORATIVE_ARROWS_REGEX = new RegExp(`${DECORATIVE_ARROW_CLASS}(?:\\s*${DECORATIVE_ARROW_CLASS})+`, 'g');
const STANDALONE_DECORATIVE_SYMBOL_REGEX = new RegExp(`^(?:${NON_PROSE_SYMBOL_CLASS}|[\\s\\-–—|>*~=/\\\\:;.,।+!?])+$`);

/**
 * Strips leading non-prose symbol/punctuation runs (e.g. "→ → → ", ">>> ", "*** ", "● ", "❖ ",
 * icon-font PUA glyphs) and repeated arrow runs (2+ arrows separated only by spaces),
 * while preserving legitimate sentence openers ("...", quotes, brackets, currency, "-5%", "+10%")
 * and single mid-sentence arrows such as "ঢাকা → চট্টগ্রাম".
 */
export const stripLeadingDecorativeSymbols = (rawText: string): string => {
    if (!rawText) return rawText;
    return rawText
        .replace(LEADING_NON_PROSE_RUN_REGEX, '')
        .replace(REPEATED_DECORATIVE_ARROWS_REGEX, ' ')
        .replace(/ {2,}/g, ' ')
        .trim();
};

// Breadcrumb or pipe-delimited navigation bars (e.g. "প্রচ্ছদ > জাতীয় > শিক্ষা", "Home / News / Tech")
const BREADCRUMB_OR_NAV_REGEX = /^(?:[\u0980-\u09FFa-zA-Z0-9\s-]{2,28}(?:\s*(?:>|»|›|→|←|⇒|➜|➔|➤|►|▸|▶|\||\/)\s*[\u0980-\u09FFa-zA-Z0-9\s-]{2,28}){2,})$/;

// Positive journalistic prose signals (attribution verbs, reporting phrases, quoted speech)
const JOURNALISTIC_VERB_REGEX = /(?:বলেন|জানান|জানিয়েছেন|উল্লেখ\s*করেন|বলা\s*হয়|জানা\s*গেছে|অভিযোগ\s*করেন|দাবি\s*করেন|নিশ্চিত\s*করেছেন|জানানো\s*হয়েছে|ঘোষণা\s*করেছেন|ব্যাখ্যা\s*করেন|জানিয়েছে|হয়েছে|করেছে|করেন|রয়েছে|said|told|reported|according\s+to|stated|announced|confirmed)/i;
const DIRECT_QUOTE_REGEX = /(?:“[^”]{12,}”|‘[^’]{12,}’|"[^"]{16,}")/;

export interface ScoreJournalisticProseOptions {
    linkRatio?: number;
    dominantScript?: 'bangla' | 'english' | null;
}

export interface ClassifyTextBlockOptions {
    position?: 'edge' | 'middle';
    linkRatio?: number;
    learnedHashes?: Set<string> | null;
    dominantScript?: 'bangla' | 'english' | null;
    userNoisePatterns?: Set<string> | null;
}

export interface TextBlockClassification {
    score: number;
    proseScore: number;
    isBoilerplate: boolean;
    isSuspect: boolean;
    reasons: string[];
}

export interface BoilerplateOptions {
    learnedHashes?: Set<string> | null;
    learnedLeadingSymbols?: Set<string> | null;
    onRemovedElement?: (el: Element) => void;
    onSuspectBlock?: (text: string) => void;
}

export interface CleanInlineNoiseOptions {
    learnedPrefixes?: Set<string> | null;
    learnedSuffixes?: Set<string> | null;
    learnedLeadingSymbols?: Set<string> | null;
}

export interface DeduplicateOptions {
    title?: string | null;
}

export interface ChunkSentencesOptions {
    maxSentencesPerParagraph?: number;
    targetMaxChars?: number;
    hardMaxChars?: number;
}

/**
 * Score positive journalistic "news-ness" of a text block (0 to ~8+).
 * Higher scores mean strong narrative news prose; 0 means nav/label/widget chrome.
 */
export const scoreJournalisticProse = (
    rawText: unknown,
    options: ScoreJournalisticProseOptions = {}
): number => {
    const text = normalizeBanglaText(rawText);
    if (!text) return 0;

    const { linkRatio = 0, dominantScript = null } = options;
    let score = 0;

    // 1. Narrative length & sentence punctuation
    const sentenceEndings = (text.match(/[।.?!](?:\s|$|[”"’')\]])/g) || []).length;
    if (sentenceEndings >= 1) score += 1.5;
    if (sentenceEndings >= 2) score += 1.5;
    if (text.length >= 90) score += 1.5;
    if (text.length >= 180) score += 1.0;

    // 2. Journalistic reporting verbs / attribution
    if (JOURNALISTIC_VERB_REGEX.test(text)) {
        score += 1.5;
    }

    // 3. Direct quoted speech
    if (DIRECT_QUOTE_REGEX.test(text)) {
        score += 1.2;
    }

    // 4. Penalize link-heavy blocks (nav / related headlines)
    if (linkRatio > 0.6) {
        score -= 2.5;
    } else if (linkRatio > 0.35) {
        score -= 1.0;
    }

    // 5. Script consistency check (a short English-only widget inside a Bangla article)
    if (dominantScript === 'bangla' && text.length < 120) {
        const bnChars = (text.match(/[\u0980-\u09FF]/g) || []).length;
        const latinChars = (text.match(/[a-zA-Z]/g) || []).length;
        if (bnChars === 0 && latinChars >= 8 && sentenceEndings === 0) {
            score -= 2.0;
        }
    }

    return Math.max(0, Number(score.toFixed(2)));
};

/**
 * Score a single text block for how likely it is to be non-news boilerplate.
 */
export const classifyTextBlock = (
    rawText: unknown,
    options: ClassifyTextBlockOptions = {}
): TextBlockClassification => {
    const text = normalizeBanglaText(rawText);
    if (!text) return { score: 0, proseScore: 0, isBoilerplate: false, isSuspect: false, reasons: [] };

    const { position = 'middle', linkRatio = 0, learnedHashes = null, dominantScript = null } = options;
    let score = 0;
    const reasons: string[] = [];

    // 0. Cross-article learned boilerplate fingerprint (highest confidence)
    if (learnedHashes && learnedHashes.size > 0) {
        const hash = hashArticleBlock(text);
        if (hash && learnedHashes.has(hash)) {
            return {
                score: 10,
                proseScore: 0,
                isBoilerplate: true,
                isSuspect: true,
                reasons: ['learned-fingerprint'],
            };
        }
    }

    // Standalone decorative arrow/symbol blocks (e.g. "→", "→ → →", "•••")
    if (text.length <= 40 && STANDALONE_DECORATIVE_SYMBOL_REGEX.test(text)) {
        return {
            score: 4.5,
            proseScore: 0,
            isBoilerplate: true,
            isSuspect: true,
            reasons: ['decorative-symbol-only'],
        };
    }

    // Standalone in-article ad-slot labels (e.g. "বিজ্ঞাপন", "Advertisement", "Sponsored")
    if (text.length <= 32 && STANDALONE_AD_LABEL_REGEX.test(text)) {
        return {
            score: 4.5,
            proseScore: 0,
            isBoilerplate: true,
            isSuspect: true,
            reasons: ['ad-slot-label'],
        };
    }

    // Standalone mid-article "আরও পড়ুন: [Headline]" / "Read also: [Headline]" cards
    if (text.length <= 220 && STANDALONE_READ_MORE_LINE_REGEX.test(text)) {
        return {
            score: 4.2,
            proseScore: 0,
            isBoilerplate: true,
            isSuspect: true,
            reasons: ['inline-read-more-card'],
        };
    }

    // Social embed placeholders, loading stubs & reading-time/tag pills
    if (text.length <= 160 && EMBED_OR_UI_STUB_REGEX.test(text)) {
        return {
            score: 4.0,
            proseScore: 0,
            isBoilerplate: true,
            isSuspect: true,
            reasons: ['embed-or-ui-stub'],
        };
    }

    // Breadcrumb or pipe-delimited navigation bars
    if (text.length <= 120 && BREADCRUMB_OR_NAV_REGEX.test(text) && !/[।?!]$/.test(text)) {
        score += position === 'edge' ? 3.5 : 2.5;
        reasons.push('breadcrumb-or-nav');
    }

    // 1. Semantic pattern hits
    let signalHits = 0;
    for (const { weight, regex } of IMPRINT_AND_MASTHEAD_SIGNALS) {
        if (regex.test(text)) {
            score += weight;
            signalHits++;
            reasons.push(regex.source.slice(0, 32));
        }
    }

    // 2. Structural contact density (phone numbers, addresses, colons)
    const phoneMatches = text.match(PHONE_NUMBER_REGEX) || [];
    if (phoneMatches.length >= 2) {
        score += 3;
        reasons.push('multi-phone');
    } else if (phoneMatches.length === 1 && text.length < 180) {
        score += 1.5;
        reasons.push('single-phone');
    }

    const addressMatches = text.match(ADDRESS_MARKER_REGEX) || [];
    if (addressMatches.length >= 2 && text.length < 300) {
        score += 2;
        reasons.push('multi-address');
    } else if (addressMatches.length === 1 && signalHits >= 1) {
        score += 1;
        reasons.push('address-with-signal');
    }

    const colonCount = (text.match(/:/g) || []).length;
    if (colonCount >= 2 && text.length < 220 && signalHits >= 1) {
        score += 1.5;
        reasons.push('kv-metadata');
    }

    // Short standalone reporter/desk/initials credit at top or bottom
    if (text.length <= 95 && SHORT_CREDIT_LINE_REGEX.test(text)) {
        score += position === 'middle' ? 1.5 : 3.2;
        reasons.push('credit-line');
    }

    // High link ratio in short blocks (related links / nav clutter)
    if (linkRatio >= 0.85 && text.length < 160 && !/[।?!]$/.test(text)) {
        score += 2;
        reasons.push('link-heavy');
    }

    // Numeric/calendar widget blocks (e.g. year dropdown "20132014...2026" or day grids "1 2 3 ... 31")
    const blockLetters = (text.match(/[\u0980-\u09FFa-zA-Z]/g) || []).length;
    const blockDigits = (text.match(/[0-9০-৯]/g) || []).length;
    if (blockDigits >= 20 && blockLetters < 25) {
        score += 3.5;
        reasons.push('numeric-widget');
    }

    const proseScore = scoreJournalisticProse(text, { linkRatio, dominantScript });

    // Guard 1: Long narrative prose (> 350 chars with multiple normal sentences and only weak hits)
    // should not be misclassified as boilerplate unless it has overwhelming signals.
    const sentenceCount = (text.match(/[।.?!](?:\s|$)/g) || []).length;
    if (text.length > 360 && sentenceCount >= 3 && score < 5) {
        score -= 2;
        reasons.push('long-prose-guard');
    }

    // Guard 2: Strong journalistic prose (reporting verbs + quotes/multi-sentence narrative)
    // protects genuine reporting about editors, newspapers, helplines, or social platforms.
    if (proseScore >= 5.5 && score > 0 && score < 5.0 && linkRatio < 0.35) {
        score -= 1.5;
        reasons.push('strong-prose-protection');
    }

    // Boost: Zero-prose edge blocks that already tripped a suspect signal are almost always chrome
    if (position === 'edge' && proseScore === 0 && score >= 1.5 && text.length < 110) {
        score += 1.0;
        reasons.push('zero-prose-edge-boost');
    }

    score = Math.max(0, Number(score.toFixed(2)));
    const threshold = position === 'middle' ? 3.0 : 2.5;
    return {
        score,
        proseScore,
        isBoilerplate: score >= threshold,
        isSuspect: score >= 1.5,
        reasons,
    };
};

/**
 * Detect non-prose payloads such as archive calendar/datepicker widgets
 * (e.g. "December 2026 20132014...2026 29 30 1 2 3 ... 31") or raw number dumps.
 */
const isNonProseOrCalendarNoise = (normalized: string): boolean => {
    const letterCount = (normalized.match(/[\u0980-\u09FFa-zA-Z]/g) || []).length;
    const digitCount = (normalized.match(/[0-9০-৯]/g) || []).length;

    // A genuine news article must contain meaningful alphabetic/Bangla prose, not just digits/symbols
    if (letterCount < 45) return true;

    const alnumCount = letterCount + digitCount;
    if (alnumCount > 0 && digitCount / alnumCount > 0.55 && letterCount < 200) {
        return true;
    }

    // Calendar grid signature: month name + sequential day numbers with minimal prose
    const hasMonth = new RegExp(ENGLISH_MONTHS_REGEX.source, 'i').test(normalized)
        || new RegExp(BANGLA_MONTHS_REGEX.source).test(normalized);
    const hasSequentialDays = /(?:\b1\s+2\s+3\s+4\s+5\s+6\b|১\s+২\s+৩\s+৪\s+৫\s+৬)/.test(normalized);
    if (hasMonth && hasSequentialDays && letterCount < 250) {
        return true;
    }

    return false;
};

/**
 * Determine whether an entire extracted text payload is predominantly site footer,
 * newspaper masthead/imprint, or non-news boilerplate rather than an actual article.
 */
export const isFooterOrBoilerplate = (
    text: unknown,
    options: BoilerplateOptions = {}
): boolean => {
    if (!text) return true;
    const raw = String(text);
    const normalized = normalizeBanglaText(raw);
    if (normalized.length < 80) return true;
    if (isNonProseOrCalendarNoise(normalized)) return true;

    const { learnedHashes = null } = options;

    if (normalized.length < 1800) {
        const whole = classifyTextBlock(normalized, { position: 'edge', learnedHashes });
        if (whole.score >= 4.5) return true;
    }

    const chunks = raw
        .split(/\n+/)
        .map((c) => normalizeBanglaText(c))
        .filter((c) => c.length >= 10);

    if (chunks.length >= 2) {
        let boilerplateChars = 0;
        let totalChars = 0;
        const results = chunks.map((chunk, idx) => {
            const pos = idx === 0 || idx === chunks.length - 1 ? 'edge' : 'middle';
            return { chunk, ...classifyTextBlock(chunk, { position: pos, learnedHashes }) };
        });

        for (let i = 0; i < results.length; i++) {
            const cur = results[i];
            const prevBp = i > 0 && results[i - 1].isBoilerplate;
            const nextBp = i < results.length - 1 && results[i + 1].isBoilerplate;
            const effectiveBp = cur.isBoilerplate || (cur.isSuspect && cur.proseScore < 4.5 && (prevBp || nextBp));
            totalChars += cur.chunk.length;
            if (effectiveBp) boilerplateChars += cur.chunk.length;
        }

        if (totalChars > 0 && boilerplateChars / totalChars >= 0.55) {
            return true;
        }
    }

    return false;
};

const collectLeafTextBlocks = (root: Element): Element[] =>
    Array.from(root.querySelectorAll('p, div, li, blockquote, address, section, footer, aside'))
        .filter((el) => {
            if (!root.contains(el)) return false;
            if (el.querySelector('img, video, audio, table, figure')) return false;
            const hasNestedBlocks = Array.from(el.querySelectorAll('p, div, blockquote, ul, ol, section'))
                .some((child) => normalizeBanglaText(child.textContent).length > 15);
            return !hasNestedBlocks;
        });

const detectDominantScript = (root: Element | null | undefined): 'bangla' | 'english' | null => {
    const all = normalizeBanglaText(root?.textContent || '');
    const bn = (all.match(/[\u0980-\u09FF]/g) || []).length;
    const en = (all.match(/[a-zA-Z]/g) || []).length;
    if (bn >= en && bn > 30) return 'bangla';
    if (en > bn && en > 30) return 'english';
    return null;
};

/**
 * Remove non-news / boilerplate blocks from a parsed DOM root using block-level
 * classification + learned cross-article fingerprints + adjacent-cluster reinforcement.
 */
export const stripBoilerplateBlocksFromRoot = (
    root: Element | null | undefined,
    options: BoilerplateOptions = {}
): void => {
    if (!root) return;

    const { learnedHashes = null, learnedLeadingSymbols = null, onRemovedElement, onSuspectBlock } = options;
    const candidates = collectLeafTextBlocks(root);
    if (candidates.length === 0) return;

    const dominantScript = detectDominantScript(root);

    const evaluated = candidates.map((el, idx) => {
        const text = normalizeBanglaText(el.textContent);
        const totalLen = text.length;
        const linkLen = Array.from(el.querySelectorAll('a'))
            .reduce((sum, a) => sum + normalizeBanglaText(a.textContent).length, 0);
        const linkRatio = totalLen > 0 ? linkLen / totalLen : 0;
        const position: 'edge' | 'middle' = idx <= 1 || idx >= candidates.length - 2 ? 'edge' : 'middle';
        const isLearnedSymbolBlock = Boolean(
            learnedLeadingSymbols && learnedLeadingSymbols.size > 0 && text.length <= 24 && learnedLeadingSymbols.has(text)
        );
        const classification = isLearnedSymbolBlock
            ? { score: 8, proseScore: 0, isBoilerplate: true, isSuspect: true, reasons: ['learned-leading-symbol'] }
            : classifyTextBlock(text, { position, linkRatio, learnedHashes, dominantScript });
        if (onSuspectBlock && (classification.isSuspect || (position === 'edge' && classification.proseScore === 0 && text.length < 120))) {
            onSuspectBlock(text);
        }
        return { el, text, linkRatio, ...classification };
    });

    const toRemove = new Set<number>();
    for (let i = 0; i < evaluated.length; i++) {
        if (evaluated[i].isBoilerplate) {
            toRemove.add(i);
        }
    }

    // Cluster reinforcement: suspect non-prose blocks adjacent to confirmed boilerplate are also pruned,
    // while strong journalistic prose blocks (proseScore >= 4.5) are protected from neighbor spillover.
    let changed = true;
    while (changed) {
        changed = false;
        for (let i = 0; i < evaluated.length; i++) {
            if (toRemove.has(i)) continue;
            if (!evaluated[i].isSuspect || evaluated[i].proseScore >= 4.5) continue;
            if (toRemove.has(i - 1) || toRemove.has(i + 1)) {
                toRemove.add(i);
                changed = true;
            }
        }
    }

    for (const idx of toRemove) {
        const el = evaluated[idx].el;
        if (root.contains(el)) {
            if (onRemovedElement) onRemovedElement(el);
            el.remove();
        }
    }

    // Also strip standalone inline ad-slot labels (e.g. <span>বিজ্ঞাপন</span>, <small>Advertisement</small>)
    // and any wrapper element left empty after removing them.
    Array.from(root.querySelectorAll('span, small, label, strong, b, em, i, h5, h6')).forEach((el) => {
        if (!root.contains(el)) return;
        if (el.querySelector('img, video, audio, table, figure')) return;
        const text = normalizeBanglaText(el.textContent);
        if (text && text.length <= 32 && STANDALONE_AD_LABEL_REGEX.test(text)) {
            let parent = el.parentElement;
            if (onRemovedElement) onRemovedElement(el);
            el.remove();
            while (parent && parent !== root) {
                if (
                    !normalizeBanglaText(parent.textContent) &&
                    !parent.querySelector('img, video, audio, table, figure')
                ) {
                    const nextParent = parent.parentElement;
                    if (onRemovedElement) onRemovedElement(parent);
                    parent.remove();
                    parent = nextParent;
                } else {
                    break;
                }
            }
        }
    });
};

/**
 * Main Prose Island Trimmer:
 * Scores blocks with `netScore = proseScore - boilerplateScore` and trims stray
 * non-sentence leading chrome (breadcrumbs, stray labels, English-only share bars)
 * and trailing low-prose tails (comment prompts, short link cards, stray badges)
 * outside the contiguous news prose island.
 */
export const trimToMainProseIsland = (
    root: Element | null | undefined,
    options: { onRemovedElement?: (el: Element) => void; onSuspectBlock?: (text: string) => void } = {}
): void => {
    if (!root) return;
    const { onRemovedElement, onSuspectBlock } = options;

    const blocks = collectLeafTextBlocks(root);
    if (blocks.length < 3) return;

    const dominantScript = detectDominantScript(root);

    const scored = blocks.map((el, idx) => {
        const text = normalizeBanglaText(el.textContent);
        const totalLen = text.length;
        const linkLen = Array.from(el.querySelectorAll('a'))
            .reduce((sum, a) => sum + normalizeBanglaText(a.textContent).length, 0);
        const linkRatio = totalLen > 0 ? linkLen / totalLen : 0;
        const position: 'edge' | 'middle' = idx <= 1 || idx >= blocks.length - 2 ? 'edge' : 'middle';
        const bp = classifyTextBlock(text, { position, linkRatio, dominantScript });
        const hasSentence = /[।?!.]$/.test(text) && text.length >= 45;
        const isStrongProse = bp.proseScore >= 3.0 && !bp.isBoilerplate;
        return { el, text, linkRatio, proseScore: bp.proseScore, bpScore: bp.score, hasSentence, isStrongProse };
    });

    const firstProseIdx = scored.findIndex((b) => b.isStrongProse);
    let lastProseIdx = -1;
    for (let i = scored.length - 1; i >= 0; i--) {
        if (scored[i].isStrongProse) {
            lastProseIdx = i;
            break;
        }
    }

    if (firstProseIdx === -1 || lastProseIdx === -1) return;

    // Trim leading non-prose chrome before the first strong prose block
    for (let i = 0; i < firstProseIdx; i++) {
        const b = scored[i];
        if (!b.hasSentence && b.proseScore < 1.5 && b.text.length < 95) {
            if (root.contains(b.el)) {
                if (onRemovedElement) onRemovedElement(b.el);
                if (onSuspectBlock) onSuspectBlock(b.text);
                b.el.remove();
            }
        }
    }

    // Trim trailing non-prose clutter after the last strong prose block
    for (let i = lastProseIdx + 1; i < scored.length; i++) {
        const b = scored[i];
        const isTrailingJunk =
            (!b.hasSentence && b.proseScore < 1.5 && b.text.length < 110) ||
            (b.linkRatio >= 0.7 && b.proseScore < 2.0);
        if (isTrailingJunk && root.contains(b.el)) {
            if (onRemovedElement) onRemovedElement(b.el);
            if (onSuspectBlock) onSuspectBlock(b.text);
            b.el.remove();
        }
    }

    // Trim dangling trailing headings (e.g. an orphan <h3> left behind after a related-news list was removed)
    const stripDanglingTrailingHeadings = () => {
        let removed = true;
        while (removed) {
            removed = false;
            const lastEl = root.lastElementChild;
            if (!lastEl) break;
            if (/^H[1-6]$/.test(lastEl.tagName)) {
                lastEl.remove();
                removed = true;
            } else if (
                (lastEl.tagName === 'DIV' || lastEl.tagName === 'SECTION') &&
                !lastEl.querySelector('p, img, video, audio, table, blockquote, ul, ol') &&
                lastEl.querySelector('h1, h2, h3, h4, h5, h6')
            ) {
                lastEl.remove();
                removed = true;
            }
        }
    };
    stripDanglingTrailingHeadings();
};

// --- Title-Echo & Duplicate Paragraph Deduplication ---

const tokenizeForSimilarity = (rawText: unknown): Set<string> => {
    const normalized = normalizeBanglaText(rawText)
        .toLowerCase()
        .replace(/[^\u0980-\u09FFa-z0-9০-৯\s]/g, ' ');
    return new Set(
        normalized
            .split(/\s+/)
            .filter((w) => w.length >= 2)
    );
};

const computeTokenOverlap = (setA: Set<string>, setB: Set<string>): { jaccard: number; containment: number } => {
    if (setA.size === 0 || setB.size === 0) return { jaccard: 0, containment: 0 };
    let intersection = 0;
    for (const token of setA) {
        if (setB.has(token)) intersection++;
    }
    const minSize = Math.min(setA.size, setB.size);
    const unionSize = setA.size + setB.size - intersection;
    return {
        jaccard: intersection / unionSize,
        containment: intersection / minSize,
    };
};

/**
 * Removes:
 * 1. Leading blocks that echo the article title (already shown in the modal header)
 * 2. Repeated / near-identical paragraphs (>= 85% Jaccard) AND truncated/subset
 *    duplicates (>= 92% containment, always keeping the fuller paragraph)
 * 3. Consecutive duplicate headings
 */
export const deduplicateBlocksInRoot = (
    root: Element | null | undefined,
    options: DeduplicateOptions = {}
): void => {
    if (!root) return;
    const { title = null } = options;

    const titleTokens = title ? tokenizeForSimilarity(title) : null;
    const blocks = Array.from(root.querySelectorAll('h1, h2, h3, h4, p, div, blockquote'))
        .filter((el) => {
            if (!root.contains(el)) return false;
            if (el.querySelector('img, video, audio, table, figure')) return false;
            const hasNested = Array.from(el.querySelectorAll('p, div, blockquote'))
                .some((child) => normalizeBanglaText(child.textContent).length > 15);
            return !hasNested;
        });

    const seenProse: Array<{ el: Element; text: string; tokens: Set<string> }> = [];
    let lastHeadingNormalized = '';

    blocks.forEach((el, idx) => {
        if (!root.contains(el)) return;
        const text = normalizeBanglaText(el.textContent);
        if (text.length < 15) return;

        const isHeading = /^H[1-4]$/.test(el.tagName);
        if (isHeading) {
            const normHeading = text.toLowerCase();
            if (normHeading && normHeading === lastHeadingNormalized) {
                el.remove();
                return;
            }
            lastHeadingNormalized = normHeading;
        } else {
            lastHeadingNormalized = '';
        }

        const tokens = tokenizeForSimilarity(text);
        if (tokens.size < 3) return;

        // 1. Check first 3 blocks (or any heading in the first 4) for headline echo
        if ((idx < 3 || (isHeading && idx < 4)) && title && titleTokens && titleTokens.size >= 3 && text.length <= (title.length * 1.6 + 30)) {
            const { jaccard, containment } = computeTokenOverlap(tokens, titleTokens);
            if (jaccard >= 0.72 || (containment >= 0.85 && tokens.size <= titleTokens.size + 3)) {
                el.remove();
                return;
            }
        }

        // 2. Check for duplicate / near-identical / truncated-subset paragraphs anywhere in the article
        if (text.length >= 45) {
            for (let i = 0; i < seenProse.length; i++) {
                const prev = seenProse[i];
                if (!root.contains(prev.el)) continue;
                const { jaccard, containment } = computeTokenOverlap(tokens, prev.tokens);
                if (jaccard >= 0.85) {
                    // Keep whichever version is slightly fuller
                    if (text.length > prev.text.length + 25) {
                        prev.el.remove();
                        seenProse[i] = { el, text, tokens };
                    } else {
                        el.remove();
                    }
                    return;
                }
                // Truncated/subset duplicate (e.g. RSS lead paragraph echoed verbatim inside full lead)
                if (containment >= 0.92 && Math.min(tokens.size, prev.tokens.size) >= 6) {
                    if (text.length > prev.text.length + 20) {
                        prev.el.remove();
                        seenProse[i] = { el, text, tokens };
                        return;
                    }
                    if (prev.text.length >= text.length) {
                        el.remove();
                        return;
                    }
                }
            }
            seenProse.push({ el, text, tokens });
        }
    });
};

// --- Inline & Trailing Noise Surgery + Dateline Styling + Punctuation Polish ---

const TRAILING_INLINE_NOISE_PATTERNS = [
    // Glued inline "Read More: ..." or video CTA tails at the end of a paragraph
    /\s*(?:আর[োও]\s*প\u09DCুন|এছা\u09DCাও\s*প\u09DCুন|ভিডিও(?:টি)?\s*দেখতে\s*এখানে\s*ক্লিক\s*করুন|read\s*(?:more|also)|also\s*read)\s*:?.*$/i,
    // Trailing reporter/editor initials glued to the last sentence (e.g. "/এসএনআর/এএসএম", "(এসআর/এমএইচ)", "এমএইচ/জেডএইচ")
    /\s*(?:\(\s*[\u0980-\u09FF]{1,8}\s*\/\s*[\u0980-\u09FF]{1,8}(?:\s*\/\s*[\u0980-\u09FF]{1,8})?\s*\)|\/?\s*[\u0980-\u09FF]{1,8}\s*\/\s*[\u0980-\u09FF]{1,8}(?:\s*\/\s*[\u0980-\u09FF]{1,8})?)\s*$/,
    // Trailing Bangla/English wire/agency tags (e.g. "(ইউএনবি)", "(বাসস)", "(UNB)", "(BSS)", "— Reuters")
    /\s*(?:\(\s*(?:ইউএনবি|বাসস|রয়টার্স|এএফপি|এপি|বিবিসি|UNB|BSS|Reuters|AFP|AP|PTI|ANI|BBC)\s*\)|[—–-]\s*(?:ইউএনবি|বাসস|রয়টার্স|এএফপি|এপি|UNB|BSS|Reuters|AFP|AP|PTI|ANI)|\/(?:বাসস|ইউএনবি|বিএসএস))\s*\.?\s*$/i,
    // Trailing desk signature glued with dash (e.g. "—নিজস্ব প্রতিবেদক", "- অনলাইন ডেস্ক", "— Staff Correspondent")
    /\s*[—–-]\s*(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|staff\s*correspondent|staff\s*reporter|online\s*desk|news\s*desk)\.?\s*$/i,
];

// Standalone trailing inline child (e.g. <span>/এসএনআর/এএসএম</span>, <strong>(UNB)</strong>)
const TRAILING_NOISE_ELEMENT_REGEX = /^(?:(?:\(\s*[\u0980-\u09FF]{1,8}\s*\/\s*[\u0980-\u09FF]{1,8}(?:\s*\/\s*[\u0980-\u09FF]{1,8})?\s*\)|\/?\s*[\u0980-\u09FF]{1,8}\s*\/\s*[\u0980-\u09FF]{1,8}(?:\s*\/\s*[\u0980-\u09FF]{1,8})?)|(?:\(\s*(?:ইউএনবি|বাসস|রয়টার্স|এএফপি|এপি|UNB|BSS|Reuters|AFP|AP)\s*\)|[—–-]?\s*(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|UNB|BSS|Reuters|AFP))\.?)$/i;

// Redundant desk prefixes at the very start of paragraph 1
const LEADING_DESK_PREFIX_REGEX = /^(?:(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|ক্রীড়া\s*প্রতিবেদক|বিনোদন\s*ডেস্ক|আন্তর্জাতিক\s*ডেস্ক|staff\s*correspondent|staff\s*reporter|online\s*desk|news\s*desk|sports\s*desk|special\s*correspondent)(?:\s*,\s*[\u0980-\u09FFa-zA-Z\s]{2,25})?\s*[:\-–—|]+\s*)/i;

// Clean print-style Bangla & English city datelines at the start of paragraph 1
const BANGLA_CITIES = [
    'ঢাকা', 'চট্টগ্রাম', 'সিলেট', 'রাজশাহী', 'খুলনা', 'বরিশাল', 'রংপুর', 'ময়মনসিংহ',
    'কুমিল্লা', 'গাজীপুর', 'নারায়ণগঞ্জ', 'কক্সবাজার', 'যশোর', 'বগুড়া', 'নরসিংদী', 'টাঙ্গাইল',
    'ফরিদপুর', 'দিনাজপুর', 'পাবনা', 'কুষ্টিয়া', 'সাতক্ষীরা', 'নোয়াখালী', 'ফেনী', 'ব্রাহ্মণবাড়িয়া',
    'চাঁদপুর', 'মৌলভীবাজার', 'হবিগঞ্জ', 'সুনামগঞ্জ', 'পটুয়াখালী', 'ভোলা', 'জামালপুর', 'নেত্রকোনা',
    'কিশোরগঞ্জ', 'মানিকগঞ্জ', 'মুন্সীগঞ্জ', 'মাদারীপুর', 'শরীয়তপুর', 'জয়পুরহাট', 'নওগাঁ', 'নাটোর',
    'সিরাজগঞ্জ', 'চাঁপাইনবাবগঞ্জ', 'গাইবান্ধা', 'কুড়িগ্রাম', 'লালমনিরহাট', 'নীলফামারী', 'ঠাকুরগাঁও',
    'পঞ্চগড়', 'বাগেরহাট', 'চুয়াডাঙ্গা', 'ঝিনাইদহ', 'মাগুরা', 'মেহেরপুর', 'নড়াইল', 'বরগুনা',
    'ঝালকাঠি', 'পিরোজপুর', 'বান্দরবান', 'খাগড়াছড়ি', 'রাঙামাটি', 'লক্ষ্মীপুর', 'শেরপুর', 'গোপালগঞ্জ',
    'রাজবাড়ী', 'লন্ডন', 'ওয়াশিংটন', 'নিউইয়র্ক', 'নয়াদিল্লি', 'কলকাতা', 'বেইজিং', 'মস্কো',
    'কিয়েভ', 'জেনেভা', 'প্যারিস', 'টোকিও', 'দোহা', 'রিয়াদ', 'দুবাই', 'কায়রো', 'ইসলামাবাদ', 'ব্যাংকক',
];
const ENGLISH_CITIES = [
    'DHAKA', 'CHATTOGRAM', 'CHITTAGONG', 'SYLHET', 'RAJSHAHI', 'KHULNA', 'BARISHAL',
    'RANGPUR', 'MYMENSINGH', 'CUMILLA', 'GAZIPUR', 'NARAYANGANJ', 'COX\'S BAZAR',
    'LONDON', 'WASHINGTON', 'NEW YORK', 'NEW DELHI', 'KOLKATA', 'BEIJING', 'MOSCOW',
    'KYIV', 'GENEVA', 'PARIS', 'TOKYO', 'DOHA', 'RIYADH', 'DUBAI', 'BRUSSELS', 'CAIRO',
];
const CITY_DATELINE_REGEX = new RegExp(
    `^((?:${BANGLA_CITIES.join('|')}|${ENGLISH_CITIES.join('|')})(?:\\s*,\\s*(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{1,2}|\\d{1,2}\\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*))?(?:\\s*\\((?:UNB|BSS|Reuters|AFP|AP|PTI|ANI|বাসস|ইউএনবি)\\))?\\s*[:\\-–—])\\s*`,
    'i'
);

const NAMED_HTML_ENTITIES: Record<string, string> = {
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    nbsp: ' ',
    amp: '&',
    quot: '"',
    apos: "'",
    laquo: '«',
    raquo: '»',
    lsaquo: '‹',
    rsaquo: '›',
    rarr: '→',
    larr: '←',
    uarr: '↑',
    darr: '↓',
    harr: '↔',
    rArr: '⇒',
    lArr: '⇐',
    bull: '•',
    middot: '·',
    copy: '©',
    reg: '®',
    trade: '™',
    times: '×',
    divide: '÷',
    plusmn: '±',
    deg: '°',
    zwj: '',
    zwnj: '',
    shy: '',
};

/**
 * Safely decodes stray double-encoded HTML entities (e.g. `&rsquo;`, `&nbsp;`, `&#39;`, `&#x2019;`)
 * that occasionally leak into scraped article text nodes. Intentionally excludes `<` and `>`
 * so decoded text can never introduce HTML markup.
 */
export const decodeStrayHtmlEntities = (rawText: string): string => {
    if (!rawText?.includes('&')) return rawText;
    return rawText
        .replace(/&([a-zA-Z]{2,10});/g, (match, name: string) => {
            const key = name.toLowerCase();
            return Object.hasOwn(NAMED_HTML_ENTITIES, key)
                ? NAMED_HTML_ENTITIES[key]
                : match;
        })
        .replace(/&#(\d{2,7});/g, (match, numStr: string) => {
            const cp = Number.parseInt(numStr, 10);
            if (!Number.isFinite(cp) || cp < 32 || cp === 60 || cp === 62 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
                return match;
            }
            return cp === 160 ? ' ' : String.fromCodePoint(cp);
        })
        .replace(/&#x([0-9a-fA-F]{2,6});/g, (match, hexStr: string) => {
            const cp = Number.parseInt(hexStr, 16);
            if (!Number.isFinite(cp) || cp < 32 || cp === 60 || cp === 62 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
                return match;
            }
            return cp === 160 ? ' ' : String.fromCodePoint(cp);
        });
};

const escapeRegexLiteral = (str: string): string =>
    str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildUserNoiseRegex = (pattern: string): RegExp | null => {
    const clean = normalizeBanglaText(pattern);
    if (!clean) return null;
    const escaped = escapeRegexLiteral(clean).replace(/\s+/g, '\\s+');
    let prefix = '';
    let suffix = '';

    if (/^[a-zA-Z0-9]/.test(clean)) {
        prefix = '(?<![a-zA-Z0-9])';
    } else if (/^[\u0980-\u09FF]/.test(clean)) {
        prefix = '(?<![\\u0980-\\u09FF])';
    }

    if (/[a-zA-Z0-9]$/.test(clean)) {
        suffix = '(?![a-zA-Z0-9])';
    } else if (/[\u0980-\u09FF]$/.test(clean)) {
        suffix = '(?![\\u0980-\\u09FF])';
    }

    try {
        return new RegExp(`${prefix}${escaped}${suffix}`, 'gi');
    } catch {
        return new RegExp(escaped, 'gi');
    }
};

/**
 * Strips user-defined noise words, letters, entities, or phrases from a plain string.
 */
export const stripUserNoiseFromString = (
    rawText: string,
    userNoisePatterns: Set<string> | readonly string[] | null | undefined
): string => {
    if (!rawText || !userNoisePatterns) return rawText;
    const list = Array.isArray(userNoisePatterns)
        ? userNoisePatterns
        : Array.from(userNoisePatterns);
    if (list.length === 0) return rawText;

    const sorted = list
        .map((p) => normalizeBanglaText(p))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);

    let out = rawText;
    let changed = false;
    for (const pat of sorted) {
        const rx = buildUserNoiseRegex(pat);
        if (!rx) continue;
        const next = out.replace(rx, '');
        if (next !== out) {
            out = next;
            changed = true;
        }
    }

    if (!changed) return rawText;
    return out
        .replace(/ {2,}/g, ' ')
        .replace(/\s+([।,;?!])/g, '$1');
};

/**
 * Strips user-added cleaner database patterns from an article DOM root:
 * 1. Removes whole leaf blocks that match a user pattern verbatim.
 * 2. Surgically strips inline occurrences from text nodes (with script-aware word boundaries
 *    for alphanumeric/Bangla tokens so real words are never corrupted).
 * 3. Cleans up any elements left empty after stripping.
 */
export const stripUserNoisePatternsFromRoot = (
    root: Element | null | undefined,
    userNoisePatterns: Set<string> | null | undefined
): void => {
    if (!root || !userNoisePatterns || userNoisePatterns.size === 0) return;

    const sorted = Array.from(userNoisePatterns)
        .map((p) => normalizeBanglaText(p))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
    if (sorted.length === 0) return;

    const exactLowerSet = new Set(sorted.map((p) => p.toLowerCase()));

    // 1. Whole-block exact match removal
    const candidates = Array.from(
        root.querySelectorAll('p, div, li, blockquote, span, figcaption, h1, h2, h3, h4, h5, h6, address, footer, aside')
    );
    for (const el of candidates) {
        if (!root.contains(el)) continue;
        if (el.querySelector('img, video, audio, table, figure')) continue;
        const text = normalizeBanglaText(el.textContent);
        if (text && exactLowerSet.has(text.toLowerCase())) {
            let parent = el.parentElement;
            el.remove();
            while (parent && parent !== root) {
                if (
                    !normalizeBanglaText(parent.textContent) &&
                    !parent.querySelector('img, video, audio, table, figure')
                ) {
                    const next = parent.parentElement;
                    parent.remove();
                    parent = next;
                } else {
                    break;
                }
            }
        }
    }

    // 2. Inline text-node stripping
    const doc = root.ownerDocument;
    if (!doc || typeof doc.createTreeWalker !== 'function') return;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
        textNodes.push(current as Text);
        current = walker.nextNode();
    }

    for (const node of textNodes) {
        const raw = node.textContent || '';
        if (!raw.trim()) continue;
        const cleaned = stripUserNoiseFromString(raw, sorted);
        if (cleaned !== raw) {
            node.textContent = cleaned;
        }
    }

    // 3. Remove any elements left completely empty
    Array.from(root.querySelectorAll('p, div, span, strong, b, em, i, li, blockquote')).forEach((el) => {
        if (!root.contains(el)) return;
        if (!normalizeBanglaText(el.textContent) && !el.querySelector('img, video, audio, table, figure, br')) {
            el.remove();
        }
    });
};

/**
 * Polishes common Bangla/English scraped punctuation spacing issues on a single text node:
 * - Decodes stray double-encoded HTML entities (e.g. `&rsquo;`, `&nbsp;`, `&#39;`)
 * - Removes stray spaces before Bangla dari (।), comma, semicolon, ? and !
 * - Inserts a missing space after Bangla dari (।) when glued to the next letter
 * - Collapses non-breaking spaces / repeated whitespace
 */
export const polishInlinePunctuation = (rawText: string): string => {
    if (!rawText) return rawText;
    const hasLeadingSpace = /^\s/.test(rawText);
    const hasTrailingSpace = /\s$/.test(rawText);
    let cleaned = decodeStrayHtmlEntities(rawText)
        .replace(/\u00A0/g, ' ')
        // Collapse repeated decorative arrow runs (e.g. "→ → →") while preserving single mid-sentence arrows
        .replace(REPEATED_DECORATIVE_ARROWS_REGEX, ' ')
        // Stray space before Bangla dari, comma, semicolon, question/exclamation mark
        .replace(/\s+([।,;?!])/g, '$1')
        // Missing space after Bangla dari or comma when glued directly to the next word
        .replace(/।([\u0980-\u09FFa-zA-Z“‘"'(])/g, '। $1')
        .replace(/,([\u0980-\u09FF])/g, ', $1')
        // Collapse repeated spaces
        .replace(/ {2,}/g, ' ')
        .trim();

    if (!cleaned) return hasLeadingSpace || hasTrailingSpace ? ' ' : '';
    return `${hasLeadingSpace ? ' ' : ''}${cleaned}${hasTrailingSpace ? ' ' : ''}`;
};

const getLastMeaningfulChild = (el: Element): ChildNode | null => {
    let curr = el.lastChild;
    while (curr && curr.nodeType === 3 && !(curr.textContent || '').trim()) {
        const emptyNode = curr;
        curr = curr.previousSibling;
        emptyNode.remove();
    }
    return curr;
};

const INLINE_PREFIX_DELIMITER_CLASS = '[:\\-–—|→←⇒➜➔➤►▸▶»›>]';
const INLINE_PREFIX_CANDIDATE_REGEX = new RegExp(`^([^\\s।.?!][^।.?!]{2,34}?)\\s*${INLINE_PREFIX_DELIMITER_CLASS}+\\s+\\S`);
const INLINE_SUFFIX_CANDIDATE_REGEX = /(?:\s*[—–\-|/]\s*|\s*[\(\[])([^\s।.?!][^।.?!]{1,34}?)(?:[\)\]])?\s*\.?\s*$/;

const normalizeInlineTag = (raw: string): string =>
    normalizeBanglaText(raw).toLowerCase().replace(/^[\s:,\-–—|/(\[→←⇒➜➔➤►▸▶»›>]+|[\s:,\-–—|/)\].→←⇒➜➔➤►▸▶»›>]+$/g, '').trim();

/**
 * Extracts short leading non-prose symbol prefixes (even 1-char glyphs like "→", "❖",
 * icon-font PUA chars, or ">>>") from text nodes and leading inline wrapper nodes
 * so recurring site-specific layout artifacts are self-learned without any 12-char limit.
 */
export const extractLeadingSymbolCandidates = (
    root: Element | null | undefined
): string[] => {
    if (!root) return [];
    const found = new Set<string>();
    const blocks = Array.from(root.querySelectorAll('p, div, li, blockquote'))
        .filter((el) => {
            if (!root.contains(el)) return false;
            if (el.querySelector('p, div, blockquote, ul, ol')) return false;
            return normalizeBanglaText(el.textContent).length > 0;
        })
        .slice(0, 6);

    for (const el of blocks) {
        // Standalone symbol-only block (e.g. "<p>→ → →</p>", "<div>\uE901</div>")
        const fullText = normalizeBanglaText(el.textContent);
        if (fullText && fullText.length <= 24 && STANDALONE_DECORATIVE_SYMBOL_REGEX.test(fullText)) {
            found.add(fullText);
            continue;
        }

        // Walk leading inline symbol nodes / text nodes inside the paragraph
        let curr: ChildNode | null = el.firstChild;
        let steps = 0;
        while (curr && steps++ < 6) {
            if (curr.nodeType === 3) {
                const raw = curr.textContent || '';
                if (!raw.trim()) {
                    curr = curr.nextSibling;
                    continue;
                }
                const match = raw.match(LEADING_NON_PROSE_RUN_REGEX);
                if (match) {
                    const sym = normalizeBanglaText(match[0]);
                    if (sym && sym.length <= 24) {
                        found.add(sym);
                    }
                    if (!raw.slice(match[0].length).trim()) {
                        curr = curr.nextSibling;
                        continue;
                    }
                }
                break;
            }
            if (curr.nodeType === 1) {
                const childEl = curr as Element;
                if (childEl.querySelector('img, video, audio')) break;
                const childText = normalizeBanglaText(childEl.textContent);
                if (childText && childText.length <= 24 && STANDALONE_DECORATIVE_SYMBOL_REGEX.test(childText)) {
                    found.add(childText);
                    curr = curr.nextSibling;
                    continue;
                }
                break;
            }
            break;
        }
    }

    return Array.from(found);
};

/**
 * Extracts short delimiter-separated leading prefix (from paragraph 1) and
 * trailing signature/tag (from the last paragraph) so source-specific desk/byline
 * tags that repeat across 3+ distinct articles are automatically learned.
 */
export const extractInlinePatternCandidates = (
    root: Element | null | undefined
): { prefixes: string[]; suffixes: string[] } => {
    const prefixes: string[] = [];
    const suffixes: string[] = [];
    if (!root) return { prefixes, suffixes };

    const paragraphs = Array.from(root.querySelectorAll('p'))
        .filter((p) => root.contains(p) && normalizeBanglaText(p.textContent).length >= 40);
    if (paragraphs.length === 0) return { prefixes, suffixes };

    const firstText = normalizeBanglaText(paragraphs[0].textContent);
    // Exclude recognized city datelines (those are styled, not stripped)
    if (!CITY_DATELINE_REGEX.test(firstText)) {
        const prefixMatch = firstText.match(INLINE_PREFIX_CANDIDATE_REGEX);
        if (prefixMatch) {
            const norm = normalizeInlineTag(prefixMatch[1]);
            if (norm.length >= 3 && norm.length <= 35 && !LEADING_DESK_PREFIX_REGEX.test(`${norm}: `)) {
                prefixes.push(norm);
            }
        }
    }

    const lastText = normalizeBanglaText(paragraphs[paragraphs.length - 1].textContent);
    const suffixMatch = lastText.match(INLINE_SUFFIX_CANDIDATE_REGEX);
    if (suffixMatch && lastText.length - suffixMatch[0].length >= 25) {
        const norm = normalizeInlineTag(suffixMatch[1]);
        if (norm.length >= 2 && norm.length <= 35 && !/[।?!]/.test(norm)) {
            suffixes.push(norm);
        }
    }

    return { prefixes, suffixes };
};

/**
 * Performs surgical inline cleanup inside real news paragraphs without deleting them:
 * - Strips glued trailing reporter initials, agency tags, desk signatures, learned source suffixes,
 *   and inline "Read More" tails (both in plain text nodes AND wrapped inside trailing inline nodes)
 * - Strips redundant desk prefixes & learned source prefixes at paragraph 1 (even when wrapped in <strong>/<span>)
 * - Styles Bangla & English city datelines cleanly (idempotently)
 * - Polishes glued Bangla dari & stray punctuation spacing
 */
export const cleanInlineNoiseInRoot = (
    root: Element | null | undefined,
    options: CleanInlineNoiseOptions = {}
): void => {
    if (!root) return;
    const { learnedPrefixes = null, learnedSuffixes = null, learnedLeadingSymbols = null } = options;

    const paragraphs = Array.from(root.querySelectorAll('p'));
    if (paragraphs.length === 0) return;

    // 1. Clean trailing inline noise + polish punctuation on paragraphs
    for (const p of paragraphs) {
        if (!root.contains(p)) continue;

        // 1a. Remove trailing inline noise elements (e.g. <span>/এসএনআর/এএসএম</span> or <strong>আরও পড়ুন:</strong><a>...</a>)
        let guard = 0;
        while (guard++ < 4) {
            const last = getLastMeaningfulChild(p);
            if (!last) break;

            if (last.nodeType === 1) {
                const lastEl = last as Element;
                if (lastEl.querySelector('img, video, audio')) break;
                const elText = normalizeBanglaText(lastEl.textContent);
                const fullText = normalizeBanglaText(p.textContent);
                const normElTag = normalizeInlineTag(elText);
                const isLearnedSuffixEl = Boolean(learnedSuffixes && normElTag && learnedSuffixes.has(normElTag));
                if (elText && fullText.length - elText.length >= 20 && (TRAILING_NOISE_ELEMENT_REGEX.test(elText) || isLearnedSuffixEl)) {
                    lastEl.remove();
                    continue;
                }
                // Trailing <a> preceded by "আরও পড়ুন:" / "Read more:" inside the same <p>
                if (lastEl.tagName === 'A' && lastEl.previousSibling) {
                    const prevText = normalizeBanglaText(lastEl.previousSibling.textContent);
                    if (/(?:আর[োও]\s*প\u09DCুন|এছা\u09DCাও\s*প\u09DCুন|read\s*(?:more|also)|also\s*read)\s*:?\s*$/i.test(prevText)) {
                        const prevNode = lastEl.previousSibling;
                        lastEl.remove();
                        if (prevNode.nodeType === 3) {
                            const stripped = normalizeBanglaText(prevNode.textContent)
                                .replace(/\s*(?:আর[োও]\s*প\u09DCুন|এছা\u09DCাও\s*প\u09DCুন|read\s*(?:more|also)|also\s*read)\s*:?\s*$/i, '')
                                .trim();
                            prevNode.textContent = stripped;
                        } else if (prevNode.nodeType === 1 && prevText.length <= 28) {
                            (prevNode as Element).remove();
                        }
                        continue;
                    }
                }
                break;
            }

            if (last.nodeType === 3) {
                let txt = normalizeBanglaText(last.textContent);
                let modified = false;
                for (const pattern of TRAILING_INLINE_NOISE_PATTERNS) {
                    const nextTxt = txt.replace(pattern, '').trim();
                    const remainingTotal = normalizeBanglaText(p.textContent).length - (txt.length - nextTxt.length);
                    if (nextTxt !== txt && remainingTotal >= 15) {
                        txt = nextTxt;
                        modified = true;
                    }
                }
                if (learnedSuffixes && learnedSuffixes.size > 0) {
                    const suffixMatch = txt.match(INLINE_SUFFIX_CANDIDATE_REGEX);
                    if (suffixMatch) {
                        const normTag = normalizeInlineTag(suffixMatch[1]);
                        if (normTag && learnedSuffixes.has(normTag)) {
                            const nextTxt = txt.slice(0, txt.length - suffixMatch[0].length).trim();
                            const remainingTotal = normalizeBanglaText(p.textContent).length - (txt.length - nextTxt.length);
                            if (nextTxt !== txt && remainingTotal >= 15) {
                                txt = nextTxt;
                                modified = true;
                            }
                        }
                    }
                }
                if (modified) {
                    last.textContent = txt;
                    if (!txt) {
                        last.remove();
                        continue;
                    }
                }
                break;
            }
            break;
        }

        // 1b. Polish stray punctuation spacing on direct text nodes (skipping URLs/code)
        Array.from(p.childNodes).forEach((node) => {
            if (node.nodeType === 3 && node.textContent && !/https?:\/\//i.test(node.textContent)) {
                const polished = polishInlinePunctuation(node.textContent);
                if (polished !== node.textContent) {
                    node.textContent = polished;
                }
            }
        });
    }

    // 2. Clean leading desk prefix & style city dateline on the first substantive paragraph
    const firstP = paragraphs.find((p) => root.contains(p) && normalizeBanglaText(p.textContent).length >= 40);
    if (!firstP) return;

    // Skip if already styled with an article-dateline (idempotency guard)
    if (firstP.querySelector('.article-dateline')) return;

    const trimLeadingEmptyTextNodes = (el: Element): void => {
        while (el.firstChild && el.firstChild.nodeType === 3 && !(el.firstChild.textContent || '').trim()) {
            el.firstChild.remove();
        }
    };

    // Unwrap leading whitespace text nodes
    trimLeadingEmptyTextNodes(firstP);

    // Strip leading decorative arrow/symbol noise (e.g. "<span>→</span><span>→</span>", "→ → → ", ">>> ",
    // icon-font PUA glyphs, or source-learned leading symbols) across paragraphs
    const matchesLeadingSymbol = (txt: string): boolean =>
        Boolean(
            txt &&
                txt.length <= 24 &&
                (STANDALONE_DECORATIVE_SYMBOL_REGEX.test(txt) ||
                    (learnedLeadingSymbols && learnedLeadingSymbols.has(txt)))
        );

    for (const p of paragraphs) {
        if (!root.contains(p)) continue;
        let symGuard = 0;
        while (symGuard++ < 8) {
            trimLeadingEmptyTextNodes(p);
            const first = p.firstChild;
            if (!first) break;
            if (first.nodeType === 1) {
                const firstEl = first as Element;
                if (firstEl.querySelector('img, video, audio')) break;
                const elText = normalizeBanglaText(firstEl.textContent);
                if (matchesLeadingSymbol(elText)) {
                    firstEl.remove();
                    continue;
                }
                break;
            }
            if (first.nodeType === 3) {
                const raw = first.textContent || '';
                let stripped = raw.replace(LEADING_NON_PROSE_RUN_REGEX, '');
                if (stripped === raw && learnedLeadingSymbols && learnedLeadingSymbols.size > 0) {
                    const trimmedLead = raw.trimStart();
                    for (const sym of learnedLeadingSymbols) {
                        if (sym && trimmedLead.startsWith(sym)) {
                            const after = trimmedLead.slice(sym.length);
                            // Ensure symbol isn't part of a longer word/number if it contains letters
                            if (!/[\p{L}\p{N}]/u.test(sym) || /^\s|^$/.test(after)) {
                                stripped = after.trimStart();
                                break;
                            }
                        }
                    }
                }
                if (stripped !== raw) {
                    first.textContent = stripped;
                    if (!stripped.trim()) {
                        first.remove();
                        continue;
                    }
                }
            }
            break;
        }
    }

    // Strip leading desk prefix or learned source prefix wrapped in <strong>/<b>/<span> (e.g. "<strong>অনলাইন ডেস্ক:</strong> ...")
    if (firstP.firstChild && firstP.firstChild.nodeType === 1) {
        const firstEl = firstP.firstChild as Element;
        if (/^(?:STRONG|B|SPAN|EM|I)$/.test(firstEl.tagName)) {
            const leadElText = normalizeBanglaText(firstEl.textContent);
            const normLeadEl = normalizeInlineTag(leadElText);
            const isLearnedLeadEl = Boolean(learnedPrefixes && normLeadEl && learnedPrefixes.has(normLeadEl));
            if ((LEADING_DESK_PREFIX_REGEX.test(leadElText + ' ') || isLearnedLeadEl) && normalizeBanglaText(firstP.textContent).length - leadElText.length >= 25) {
                const remainder = isLearnedLeadEl ? '' : leadElText.replace(LEADING_DESK_PREFIX_REGEX, '').trim();
                if (!remainder) {
                    firstEl.remove();
                    trimLeadingEmptyTextNodes(firstP);
                } else {
                    firstEl.textContent = remainder;
                }
            }
        }
    }

    const leadNode: ChildNode | null = firstP.firstChild;
    if (leadNode && leadNode.nodeType === 3) {
        let leadText = normalizeBanglaText(leadNode.textContent);

        // Strip redundant desk prefix like "অনলাইন ডেস্ক: " or "Staff Correspondent: "
        const withoutDesk = leadText.replace(LEADING_DESK_PREFIX_REGEX, '').trim();
        if (withoutDesk !== leadText && withoutDesk.length >= 15) {
            leadText = withoutDesk;
            leadNode.textContent = leadText;
        }

        // Strip learned source-specific leading prefix (e.g. "কালবেলা অনলাইন: ")
        if (learnedPrefixes && learnedPrefixes.size > 0 && !CITY_DATELINE_REGEX.test(leadText)) {
            const prefixMatch = leadText.match(INLINE_PREFIX_CANDIDATE_REGEX);
            if (prefixMatch) {
                const normPrefix = normalizeInlineTag(prefixMatch[1]);
                if (normPrefix && learnedPrefixes.has(normPrefix)) {
                    const delimiterEnd = leadText.indexOf(prefixMatch[1]) + prefixMatch[1].length;
                    const afterPrefix = leadText.slice(delimiterEnd).replace(new RegExp(`^\\s*${INLINE_PREFIX_DELIMITER_CLASS}+\\s*`), '').trim();
                    if (afterPrefix.length >= 15) {
                        leadText = afterPrefix;
                        leadNode.textContent = leadText;
                    }
                }
            }
        }

        // Style recognized city dateline (e.g. "ঢাকা: ..." or "DHAKA, Dec 2 (UNB) – ...") as <strong class="article-dateline">
        const datelineMatch = leadText.match(CITY_DATELINE_REGEX);
        if (datelineMatch && leadText.length > datelineMatch[0].length + 15) {
            const doc = root.ownerDocument;
            if (doc) {
                const strong = doc.createElement('strong');
                strong.className = 'article-dateline';
                strong.textContent = datelineMatch[1].replace(/\s*[:\-–—]$/, ':');
                leadNode.textContent = ' ' + leadText.slice(datelineMatch[0].length).trimStart();
                firstP.insertBefore(strong, leadNode);
            }
        }
    }
};

// --- Intelligent Sentence Splitting & DOM-Aware Readability Chunking ---

const ABBREVIATION_END_REGEX = /(?:^|\s)(?:ড|মো|মি|প্র|অধ্যা|ইঞ্জি|ব্রি|মে|ক্যা|লে|সে|নং|খ্রি|মাও|হা|মু|আ|তাং|পৃ|সা|ব্যা|Dr|Mr|Mrs|Ms|Prof|St|Sr|Jr|Lt|Col|Gen|Rev|No|vs|etc|e\.g|i\.e|U\.S|U\.K|U\.N|S\.A|Jan|Feb|Mar|Apr|Aug|Sep|Sept|Oct|Nov|Dec|Ltd|Inc|Corp|Fig|Vol|Est|[A-Z])\.$/i;

export const splitIntoSentences = (rawText: unknown): string[] => {
    const text = normalizeBanglaText(rawText);
    if (!text) return [];

    const sentences: string[] = [];
    let current = '';
    let inDoubleQuote = false;
    let inCurlyDoubleQuote = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const next = text[i + 1] || '';
        const prev = text[i - 1] || '';

        current += ch;

        if (ch === '"') inDoubleQuote = !inDoubleQuote;
        if (ch === '“') inCurlyDoubleQuote = true;
        if (ch === '”') inCurlyDoubleQuote = false;

        const isTerminalPunct = ch === '।' || ch === '?' || ch === '!' || ch === '.';
        if (!isTerminalPunct) continue;

        if (ch === '.' && /[0-9০-৯]/.test(prev) && /[0-9০-৯]/.test(next)) continue;
        if (ch === '.' && (next === '.' || prev === '.')) continue;
        if (ch === '.' && ABBREVIATION_END_REGEX.test(current)) continue;

        let j = i + 1;
        while (j < text.length && /[”"’')\]]/.test(text[j])) {
            const closeCh = text[j];
            current += closeCh;
            if (closeCh === '"') inDoubleQuote = !inDoubleQuote;
            if (closeCh === '”') inCurlyDoubleQuote = false;
            j++;
        }

        const nextAfterClosing = text[j] || '';
        // Bangla dari (।) is an unambiguous sentence terminator even if scraped without a trailing space
        const isGluedBanglaDari = ch === '।' && /[\u0980-\u09FFa-zA-Z“‘"'(]/.test(nextAfterClosing);
        const atBoundary = j >= text.length || /\s/.test(nextAfterClosing) || isGluedBanglaDari;

        if ((inDoubleQuote || inCurlyDoubleQuote) && current.length < 260) {
            i = j - 1;
            continue;
        }

        if (atBoundary) {
            const trimmed = current.trim();
            if (trimmed) sentences.push(trimmed);
            current = '';
            while (j < text.length && /\s/.test(text[j])) j++;
            i = j - 1;
        } else {
            i = j - 1;
        }
    }

    if (current.trim()) {
        sentences.push(current.trim());
    }

    return sentences;
};

export const chunkSentencesForReadability = (
    sentences: string[],
    options: ChunkSentencesOptions = {}
): string[] => {
    const {
        maxSentencesPerParagraph = 2,
        targetMaxChars = 300,
        hardMaxChars = 460,
    } = options;

    if (!Array.isArray(sentences) || sentences.length === 0) return [];

    const chunks: string[] = [];
    let buffer: string[] = [];
    let bufferLen = 0;

    const flush = () => {
        if (buffer.length > 0) {
            chunks.push(buffer.join(' '));
            buffer = [];
            bufferLen = 0;
        }
    };

    for (const sentence of sentences) {
        const s = sentence.trim();
        if (!s) continue;

        if (
            buffer.length > 0 &&
            (buffer.length >= maxSentencesPerParagraph || bufferLen + s.length + 1 > targetMaxChars)
        ) {
            flush();
        }

        buffer.push(s);
        bufferLen += s.length + 1;

        if (bufferLen >= hardMaxChars) {
            flush();
        }
    }
    flush();

    return chunks;
};

export const formatPlainTextForReadability = (
    text: unknown,
    options: ClassifyTextBlockOptions = {}
): string[] => {
    if (!text) return [];

    const { userNoisePatterns = null } = options;
    const rawBlocks = String(text)
        .split(/\n+/)
        .map((b) => {
            const stripped = userNoisePatterns && userNoisePatterns.size > 0
                ? stripUserNoiseFromString(b, userNoisePatterns)
                : b;
            return normalizeBanglaText(decodeStrayHtmlEntities(stripped));
        })
        .filter(Boolean);

    const filteredBlocks = rawBlocks.filter((block, idx) => {
        const pos = idx === 0 || idx === rawBlocks.length - 1 ? 'edge' : 'middle';
        return !classifyTextBlock(block, { position: pos, ...options }).isBoilerplate;
    });

    const result: string[] = [];
    for (const block of filteredBlocks) {
        const sentences = splitIntoSentences(block);
        if (sentences.length >= 3 && block.length > 160) {
            result.push(...chunkSentencesForReadability(sentences));
        } else if (sentences.length >= 2 && block.length > 320) {
            result.push(...chunkSentencesForReadability(sentences));
        } else {
            result.push(block);
        }
    }

    return result;
};

// Safe inline tags that can be preserved intact during DOM-aware paragraph splitting
const SAFE_INLINE_TAGS = new Set(['A', 'STRONG', 'B', 'EM', 'I', 'SPAN', 'MARK', 'U', 'SMALL', 'SUP', 'SUB']);

/**
 * Splits a `<p>` element that may contain inline elements (`<a>`, `<strong>`, `<em>`, etc.)
 * into smaller readable `<p>` elements at sentence boundaries without corrupting markup.
 */
const splitParagraphNodeDomAware = (p: HTMLParagraphElement, doc: Document): DocumentFragment | null => {
    const childNodes = Array.from(p.childNodes);
    const hasUnsafeChild = childNodes.some(
        (node) => node.nodeType === 1 && !SAFE_INLINE_TAGS.has((node as Element).tagName)
    );
    if (hasUnsafeChild) return null;

    // Build an array of "sentence groups", where each group is an array of DOM nodes
    const sentenceGroups: Node[][] = [[]];
    let currentGroup: Node[] = sentenceGroups[0];

    for (const node of childNodes) {
        if (node.nodeType === 3) {
            const raw = node.textContent || '';
            if (!raw.trim()) {
                if (currentGroup.length > 0) {
                    currentGroup.push(doc.createTextNode(' '));
                }
                continue;
            }
            const sentences = splitIntoSentences(raw);
            if (sentences.length <= 1) {
                currentGroup.push(doc.createTextNode(raw));
                // If this text node ends with terminal sentence punctuation, start a new sentence group
                if (/[।?!.][”"’')\]]*\s*$/.test(raw) && !ABBREVIATION_END_REGEX.test(raw.trim())) {
                    currentGroup = [];
                    sentenceGroups.push(currentGroup);
                }
            } else {
                // First sentence continues the current group (in case an inline <strong> preceded it)
                currentGroup.push(doc.createTextNode(sentences[0]));
                for (let i = 1; i < sentences.length; i++) {
                    currentGroup = [doc.createTextNode(sentences[i])];
                    sentenceGroups.push(currentGroup);
                }
                // If the last piece ended cleanly with sentence punctuation, prepare next group
                if (/[।?!.][”"’')\]]*$/.test(sentences[sentences.length - 1])) {
                    currentGroup = [];
                    sentenceGroups.push(currentGroup);
                }
            }
        } else if (node.nodeType === 1) {
            currentGroup.push(node.cloneNode(true));
        }
    }

    const nonEmptySentences = sentenceGroups.filter(
        (grp) => grp.map((n) => n.textContent || '').join('').trim().length > 0
    );

    if (nonEmptySentences.length < 2) return null;

    // Group sentences into chunks of up to 2 sentences / ~300 chars
    const chunks: Node[][] = [];
    let buffer: Node[] = [];
    let bufferSentences = 0;
    let bufferChars = 0;

    const flush = () => {
        if (buffer.length > 0) {
            chunks.push(buffer);
            buffer = [];
            bufferSentences = 0;
            bufferChars = 0;
        }
    };

    for (const sentNodes of nonEmptySentences) {
        const sentText = sentNodes.map((n) => n.textContent || '').join('').trim();
        if (
            bufferSentences > 0 &&
            (bufferSentences >= 2 || bufferChars + sentText.length + 1 > 300)
        ) {
            flush();
        }
        if (buffer.length > 0) {
            buffer.push(doc.createTextNode(' '));
        }
        buffer.push(...sentNodes);
        bufferSentences++;
        bufferChars += sentText.length + 1;
        if (bufferChars >= 460) flush();
    }
    flush();

    if (chunks.length <= 1) return null;

    const fragment = doc.createDocumentFragment();
    for (const nodes of chunks) {
        const newP = doc.createElement('p');
        nodes.forEach((n) => newP.appendChild(n));
        // Trim leading/trailing whitespace on the new paragraph
        if (newP.firstChild?.nodeType === 3) {
            newP.firstChild.textContent = (newP.firstChild.textContent || '').replace(/^\s+/, '');
        }
        if (newP.lastChild?.nodeType === 3) {
            newP.lastChild.textContent = (newP.lastChild.textContent || '').replace(/\s+$/, '');
        }
        if (normalizeBanglaText(newP.textContent).length > 0) {
            fragment.appendChild(newP);
        }
    }

    return fragment;
};

const STANDALONE_QUOTE_REGEX = /^(?:“[^”]{50,340}”|‘[^’]{50,340}’|"[^"]{50,340}"|«[^»]{50,340}»)$/;

const isStandaloneBoldSubheading = (p: HTMLParagraphElement): boolean => {
    if (p.querySelector('a, img, video, audio, br, table, figure')) return false;
    const text = normalizeBanglaText(p.textContent);
    if (text.length < 6 || text.length > 85) return false;
    // Subheadings don't end with full sentence stops (questions like "কেন এই সিদ্ধান্ত?" are allowed)
    if (/[।.!]$/.test(text)) return false;
    if (p.classList.contains('article-lead-p') || p.querySelector('.article-dateline')) return false;

    const meaningfulChildren = Array.from(p.childNodes).filter(
        (n) => !(n.nodeType === 3 && !(n.textContent || '').trim())
    );
    if (meaningfulChildren.length !== 1 || meaningfulChildren[0].nodeType !== 1) return false;
    const onlyEl = meaningfulChildren[0] as Element;
    if (onlyEl.tagName !== 'STRONG' && onlyEl.tagName !== 'B') return false;

    // Must be followed by a substantive paragraph or list (not dangling at the end)
    const next = p.nextElementSibling;
    if (!next) return false;
    if (!/^(?:P|UL|OL|BLOCKQUOTE|DIV)$/.test(next.tagName)) return false;
    return normalizeBanglaText(next.textContent).length >= 40;
};

/**
 * Format cleaned article HTML for optimal readability:
 * 0. Promotes leaf prose `<div>` blocks into semantic `<p>` elements.
 * 1. Converts `<br><br>` and sentence-ending single `<br>` breaks inside `<p>` into separate `<p>` elements.
 * 2. Splits overly long `<p>` walls-of-text (BOTH plain-text AND inline-formatted `<p>` with
 *    `<a>`/`<strong>`/`<em>`) into scannable 2-sentence / ~280-char `<p>` chunks.
 * 3. Promotes standalone bold-only section titles (`<p><strong>...</strong></p>`) into `<h3 class="article-subheading">`.
 * 4. Promotes standalone direct-quote paragraphs into styled `<blockquote class="article-pullquote">`.
 * 5. Marks the opening lead paragraph with `class="article-lead-p"` for editorial hierarchy.
 */
export const formatArticleHtmlForReadability = (html: string): string => {
    if (!html || typeof html !== 'string') return html;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const root = doc.body;
    if (!root) return html;

    // Step 0: Promote leaf prose <div> elements into <p> so wall-of-text div articles get full formatting
    Array.from(root.querySelectorAll('div')).forEach((div) => {
        if (!root.contains(div)) return;
        if (div.closest('blockquote, figure, figcaption, table')) return;
        if (div.querySelector('p, div, ul, ol, h1, h2, h3, h4, h5, h6, blockquote, table, figure, img, video, audio')) return;
        const text = normalizeBanglaText(div.textContent);
        if (text.length >= 80 && /[।.?!]/.test(text)) {
            const p = doc.createElement('p');
            while (div.firstChild) {
                p.appendChild(div.firstChild);
            }
            div.replaceWith(p);
        }
    });

    // Step 1: Convert `<br><br>` sequences (and sentence-boundary single `<br>`s) inside <p> into separate <p> elements
    Array.from(root.querySelectorAll('p')).forEach((p) => {
        if (!root.contains(p)) return;
        if (p.querySelector('img, video, audio, iframe, table, figure')) return;

        if (/<br\s*\/?>\s*<br\s*\/?>/i.test(p.innerHTML)) {
            const parts = p.innerHTML
                .split(/(?:<br\s*\/?>\s*){2,}/i)
                .map((part) => part.trim())
                .filter((part) => stripHtmlTags(part).length > 0);

            if (parts.length > 1) {
                const fragment = doc.createDocumentFragment();
                for (const part of parts) {
                    const newP = doc.createElement('p');
                    newP.innerHTML = part;
                    fragment.appendChild(newP);
                }
                p.replaceWith(fragment);
                return;
            }
        }

        // Smart single-<br> paragraph split: only split when segments are substantial sentences
        if (/<br\s*\/?>/i.test(p.innerHTML)) {
            const rawParts = p.innerHTML
                .split(/<br\s*\/?>/i)
                .map((part) => part.trim())
                .filter((part) => stripHtmlTags(part).length > 0);

            if (rawParts.length >= 2) {
                const merged: string[] = [rawParts[0]];
                for (let i = 1; i < rawParts.length; i++) {
                    const prevText = stripHtmlTags(merged[merged.length - 1]);
                    const currText = stripHtmlTags(rawParts[i]);
                    if (prevText.length >= 45 && currText.length >= 45 && /[।.?!][”"’')\]]*$/.test(prevText)) {
                        merged.push(rawParts[i]);
                    } else {
                        merged[merged.length - 1] += '<br>' + rawParts[i];
                    }
                }
                if (merged.length > 1) {
                    const fragment = doc.createDocumentFragment();
                    for (const part of merged) {
                        const newP = doc.createElement('p');
                        newP.innerHTML = part;
                        fragment.appendChild(newP);
                    }
                    p.replaceWith(fragment);
                }
            }
        }
    });

    // Step 2: Split long wall-of-text <p> elements (DOM-aware — preserves <a>, <strong>, <em>)
    Array.from(root.querySelectorAll('p')).forEach((p) => {
        if (!root.contains(p)) return;
        if (p.closest('blockquote, figure, figcaption')) return;

        const text = normalizeBanglaText(p.textContent);
        if (text.length <= 200) return;

        const sentences = splitIntoSentences(text);
        const shouldSplit = sentences.length >= 3 || (sentences.length >= 2 && text.length > 320);
        if (!shouldSplit) return;

        if (p.children.length === 0) {
            const chunks = chunkSentencesForReadability(sentences);
            if (chunks.length <= 1) return;
            const fragment = doc.createDocumentFragment();
            for (const chunk of chunks) {
                const newP = doc.createElement('p');
                newP.textContent = chunk;
                fragment.appendChild(newP);
            }
            p.replaceWith(fragment);
        } else {
            const fragment = splitParagraphNodeDomAware(p, doc);
            if (fragment) {
                p.replaceWith(fragment);
            }
        }
    });

    // Step 3: Promote standalone bold-only section subheadings into semantic <h3 class="article-subheading">
    Array.from(root.querySelectorAll('p')).forEach((p, idx) => {
        if (idx === 0 || !root.contains(p)) return;
        if (p.closest('blockquote, figure, figcaption')) return;
        if (isStandaloneBoldSubheading(p)) {
            const h3 = doc.createElement('h3');
            h3.className = 'article-subheading';
            h3.textContent = normalizeBanglaText(p.textContent);
            p.replaceWith(h3);
        }
    });

    // Step 4: Promote standalone direct-quote paragraphs into clean pull-quotes
    Array.from(root.querySelectorAll('p')).forEach((p, idx) => {
        if (idx === 0 || !root.contains(p)) return;
        if (p.closest('blockquote, figure')) return;
        if (p.children.length > 0) return;
        const text = normalizeBanglaText(p.textContent);
        if (STANDALONE_QUOTE_REGEX.test(text)) {
            const bq = doc.createElement('blockquote');
            bq.className = 'article-pullquote';
            const innerP = doc.createElement('p');
            innerP.textContent = text;
            bq.appendChild(innerP);
            p.replaceWith(bq);
        }
    });

    // Step 5: Mark the opening substantive paragraph as the editorial lead paragraph
    const allP = Array.from(root.querySelectorAll('p'));
    const leadP = allP.find(
        (p) => !p.closest('blockquote, figure, figcaption') && normalizeBanglaText(p.textContent).length >= 50
    );
    if (leadP && allP.length >= 2) {
        leadP.classList.add('article-lead-p');
    }

    return root.innerHTML;
};
