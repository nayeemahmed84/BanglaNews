// Intelligent Article Cleaner & Readability Formatter
//
// Two-stage intelligence for Bangla & English news articles:
// 1. News vs. Non-News Block Classifier:
//    Scores every DOM block using semantic + structural features (imprint/masthead,
//    contact/address/phone/email density, copyright/legal, social/app CTAs, link-card
//    ratios, and adjacent-block cluster reinforcement) to strip non-news clutter
//    without losing real journalistic prose.
// 2. Readability Formatter:
//    Breaks giant "wall-of-text" paragraphs (both HTML <p> and plain text) into
//    scannable 2-sentence / ~220-320 char chunks at natural Bangla (।) & English
//    sentence boundaries while preserving quotes, abbreviations, and inline markup.

// Normalize Bengali text across NFC/NFD composition differences (ড়, ঢ়, য়) and zero-width chars
export const normalizeBanglaText = (str) =>
    String(str || '')
        .normalize('NFC')
        .replace(/\u09A1\u09BC/g, '\u09DC')
        .replace(/\u09A2\u09BC/g, '\u09DD')
        .replace(/\u09AF\u09BC/g, '\u09DF')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

export const stripHtmlTags = (html) =>
    normalizeBanglaText(String(html || '').replace(/<[^>]+>/g, ' '));

// --- Weighted Boilerplate / Non-News Signal Definitions ---
// Each signal carries a weight representing how strongly it indicates non-news content.
// Strong standalone signals (e.g. Cloudflare [email protected], copyright notice, imprint)
// score >= 3; supporting signals (e.g. phone label, address marker) score 1-2 and combine.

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
    { weight: 3, regex: /(?:হোয়াটসঅ্যাপ\s*চ্যানেল|whatsapp\s*channel|গুগল\s*নিউজে\s*ফলো\s*করুন|follow\s*us\s*on\s*google\s*news)/i },
    { weight: 2.5, regex: /(?:সর্বশেষ\s*খবর\s*পেতে\s*(?:ফলো|লাইক|যুক্ত)|ফেসবুক\s*পেজে\s*লাইক|এই\s*খবরটি\s*শেয়ার\s*করুন|কম\s*ডেটা\s*ব্যবহার\s*করতে)/i },
    { weight: 2, regex: /(?:নিউজলেটার\s*সাবস্ক্রাইব|sign\s*up\s*for\s*(?:our\s*)?newsletter)/i },
];

// Phone number patterns (Bangladesh landline/mobile in Bengali or ASCII digits)
const PHONE_NUMBER_REGEX = /(?:\+?\s*[৮8]{2}\s*[০0]?\s*[১২৩৪৫৬৭৮৯1-9][\s\-০-৯0-9]{6,13}|(?:^|[^\d০-৯])[০0][১1][৩-৯3-9][\s\-]?[০-৯0-9]{4}[\s\-]?[০-৯0-9]{4}(?:[^\d০-৯]|$))/g;

// Dhaka / Bangladesh street address markers (only used as supporting evidence, never alone)
const ADDRESS_MARKER_REGEX = /(?:সিটি\s*কমপ্লেক্স|রহিম\s*স্কয়ার|সার্কুলার\s*রোড|প্রিন্টিং\s*প্রেস|মতিঝিল|কাওরান\s*বাজার|কারওয়ান\s*বাজার|বসুন্ধরা\s*আবাসিক|সেগুনবাগিচা|নিউমার্কেট|বাণিজ্যিক\s*এলাকা|ঢাকা[\s\-–]*[১০-৯10-9]{4})/gi;

// Short reporter/desk credit or timestamp lines (e.g. "নিজস্ব প্রতিবেদক", "এসএনআর/এএসএম")
const SHORT_CREDIT_LINE_REGEX = /^(?:(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|ক্রীড়া\s*প্রতিবেদক|বিনোদন\s*ডেস্ক|আন্তর্জাতিক\s*ডেস্ক)(?:\s*[,।|–-]\s*[\u0980-\u09FF\w.\s]{0,30})?$|[\u0980-\u09FF]{1,5}\s*\/\s*[\u0980-\u09FF]{1,5}(?:\s*\/\s*[\u0980-\u09FF]{1,5})?$|প্রকাশ(?:িত)?\s*:\s*[০-৯0-9\s,:\-–/]+$|আপডেট\s*:\s*[০-৯0-9\s,:\-–/]+$)/i;

/**
 * Score a single text block for how likely it is to be non-news boilerplate
 * (site footer, newspaper imprint/masthead, contact info, promo CTA, etc.).
 *
 * Returns { score, isBoilerplate, reasons }.
 * - score >= 3.0 => strong boilerplate (safe to remove anywhere)
 * - score >= 1.5 => weak/moderate boilerplate (removed if adjacent to strong boilerplate
 *   or at the very top/bottom of the article)
 */
export const classifyTextBlock = (rawText, options = {}) => {
    const text = normalizeBanglaText(rawText);
    if (!text) return { score: 0, isBoilerplate: false, isSuspect: false, reasons: [] };

    const { position = 'middle', linkRatio = 0 } = options;
    let score = 0;
    const reasons = [];

    // 1. Semantic pattern hits
    let signalHits = 0;
    for (const { weight, regex } of IMPRINT_AND_MASTHEAD_SIGNALS) {
        if (regex.test(text)) {
            score += weight;
            signalHits++;
            reasons.push(regex.source.slice(0, 32));
        }
    }

    // 2. Structural contact density (phone numbers, colons, pipes)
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

    // High colon/pipe metadata density in short/medium blocks (e.g. "সম্পাদক: ... । প্রকাশক: ...")
    const colonCount = (text.match(/:/g) || []).length;
    if (colonCount >= 2 && text.length < 220 && signalHits >= 1) {
        score += 1.5;
        reasons.push('kv-metadata');
    }

    // Short standalone reporter/desk/initials credit at top or bottom
    if (text.length <= 75 && SHORT_CREDIT_LINE_REGEX.test(text)) {
        score += position === 'middle' ? 1.5 : 3.2;
        reasons.push('credit-line');
    }

    // High link ratio in short blocks (related links / nav clutter)
    if (linkRatio >= 0.85 && text.length < 160 && !/[।?!]$/.test(text)) {
        score += 2;
        reasons.push('link-heavy');
    }

    // Guard: Long narrative prose (> 350 chars with multiple normal sentences and only 1 weak hit)
    // should not be misclassified as boilerplate unless it has overwhelming signals.
    const sentenceCount = (text.match(/[।.?!](?:\s|$)/g) || []).length;
    if (text.length > 360 && sentenceCount >= 3 && score < 5) {
        score -= 2;
        reasons.push('long-prose-guard');
    }

    const threshold = position === 'middle' ? 3.0 : 2.5;
    return {
        score,
        isBoilerplate: score >= threshold,
        isSuspect: score >= 1.5,
        reasons,
    };
};

/**
 * Determine whether an entire extracted text payload is predominantly site footer,
 * newspaper masthead/imprint, or non-news boilerplate rather than an actual article.
 */
export const isFooterOrBoilerplate = (text) => {
    if (!text) return true;
    const raw = String(text);
    const normalized = normalizeBanglaText(raw);
    if (normalized.length < 80) return true;

    // 1. Check whole-text classification for compact payloads (< 1800 chars)
    if (normalized.length < 1800) {
        const whole = classifyTextBlock(normalized, { position: 'edge' });
        if (whole.score >= 4.5) return true;
    }

    // 2. Split into logical lines/sentences and measure boilerplate character ratio
    const chunks = raw
        .split(/\n+/)
        .map((c) => normalizeBanglaText(c))
        .filter((c) => c.length >= 10);

    if (chunks.length >= 2) {
        let boilerplateChars = 0;
        let totalChars = 0;
        const results = chunks.map((chunk, idx) => {
            const pos = idx === 0 || idx === chunks.length - 1 ? 'edge' : 'middle';
            return { chunk, ...classifyTextBlock(chunk, { position: pos }) };
        });

        for (let i = 0; i < results.length; i++) {
            const cur = results[i];
            const prevBp = i > 0 && results[i - 1].isBoilerplate;
            const nextBp = i < results.length - 1 && results[i + 1].isBoilerplate;
            const effectiveBp = cur.isBoilerplate || (cur.isSuspect && (prevBp || nextBp));
            totalChars += cur.chunk.length;
            if (effectiveBp) boilerplateChars += cur.chunk.length;
        }

        if (totalChars > 0 && boilerplateChars / totalChars >= 0.55) {
            return true;
        }
    }

    return false;
};

/**
 * Remove non-news / boilerplate blocks from a parsed DOM root using block-level
 * classification + adjacent-cluster reinforcement.
 */
export const stripBoilerplateBlocksFromRoot = (root) => {
    if (!root) return;

    // Collect leaf-ish block elements (skip wrapper divs that contain nested paragraphs/blocks)
    const candidates = Array.from(root.querySelectorAll('p, div, li, blockquote, address, section, footer, aside'))
        .filter((el) => {
            if (!root.contains(el)) return false;
            if (el.querySelector('img, video, audio, table, figure')) return false;
            // Only evaluate leaf blocks (no nested block children with substantial text)
            const hasNestedBlocks = Array.from(el.querySelectorAll('p, div, blockquote, ul, ol, section'))
                .some((child) => normalizeBanglaText(child.textContent).length > 15);
            return !hasNestedBlocks;
        });

    if (candidates.length === 0) return;

    const evaluated = candidates.map((el, idx) => {
        const text = normalizeBanglaText(el.textContent);
        const totalLen = text.length;
        const linkLen = Array.from(el.querySelectorAll('a'))
            .reduce((sum, a) => sum + normalizeBanglaText(a.textContent).length, 0);
        const linkRatio = totalLen > 0 ? linkLen / totalLen : 0;
        const position = idx <= 1 || idx >= candidates.length - 2 ? 'edge' : 'middle';
        const classification = classifyTextBlock(text, { position, linkRatio });
        return { el, text, ...classification };
    });

    // Cluster reinforcement: a suspect block sandwiched next to a confirmed boilerplate block
    // (common in multi-line newspaper footers where the address line sits between Editor and Phone)
    // is promoted to boilerplate.
    const toRemove = new Set();
    for (let i = 0; i < evaluated.length; i++) {
        if (evaluated[i].isBoilerplate) {
            toRemove.add(i);
        }
    }

    let changed = true;
    while (changed) {
        changed = false;
        for (let i = 0; i < evaluated.length; i++) {
            if (toRemove.has(i)) continue;
            if (!evaluated[i].isSuspect) continue;
            if (toRemove.has(i - 1) || toRemove.has(i + 1)) {
                toRemove.add(i);
                changed = true;
            }
        }
    }

    for (const idx of toRemove) {
        const el = evaluated[idx].el;
        if (root.contains(el)) {
            el.remove();
        }
    }
};

// --- Intelligent Sentence Splitting & Readability Paragraph Chunking ---

// Common abbreviations that end with a dot but do NOT end a sentence
const ABBREVIATION_END_REGEX = /(?:^|\s)(?:ড|মো|মি|প্র|অধ্যা|ইঞ্জি|ব্রি|মে|ক্যা|লে|সে|নং|খ্রি|Dr|Mr|Mrs|Ms|Prof|St|Sr|Jr|Lt|Col|Gen|Rev|No|vs|etc|e\.g|i\.e|U\.S|U\.K)\.$/i;

/**
 * Split a block of Bangla/English prose into clean sentences, respecting:
 * - Bengali danda (।), question mark (?), exclamation mark (!)
 * - English periods (.) while protecting abbreviations (ড., মো., Mr., U.S.) and decimals (৫.৫, 3.14)
 * - Balanced quotation marks so we don't split mid-quote awkwardly
 */
export const splitIntoSentences = (rawText) => {
    const text = normalizeBanglaText(rawText);
    if (!text) return [];

    const sentences = [];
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

        // Check sentence-ending punctuation
        const isTerminalPunct = ch === '।' || ch === '?' || ch === '!' || ch === '.';
        if (!isTerminalPunct) continue;

        // Skip decimals like 5.5 or ৫.৫
        if (ch === '.' && /[0-9০-৯]/.test(prev) && /[0-9০-৯]/.test(next)) continue;

        // Skip ellipsis (...)
        if (ch === '.' && (next === '.' || prev === '.')) continue;

        // Skip abbreviations like ড. / মো. / Mr. / U.S.
        if (ch === '.' && ABBREVIATION_END_REGEX.test(current)) continue;

        // Consume any immediately closing quotes or parentheses attached to the punctuation
        let j = i + 1;
        while (j < text.length && /[”"’')\]]/.test(text[j])) {
            const closeCh = text[j];
            current += closeCh;
            if (closeCh === '"') inDoubleQuote = !inDoubleQuote;
            if (closeCh === '”') inCurlyDoubleQuote = false;
            j++;
        }

        const nextAfterClosing = text[j] || '';
        const atBoundary = j >= text.length || /\s/.test(nextAfterClosing);

        // Don't split while inside an open quote unless the quote itself is very long (> 260 chars)
        if ((inDoubleQuote || inCurlyDoubleQuote) && current.length < 260) {
            i = j - 1;
            continue;
        }

        if (atBoundary) {
            const trimmed = current.trim();
            if (trimmed) sentences.push(trimmed);
            current = '';
            // Skip following whitespace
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

/**
 * Group sentences into reader-friendly paragraph chunks (default: ~2 sentences
 * or ~280 chars max per chunk) for effortless scanning on desktop and mobile.
 */
export const chunkSentencesForReadability = (sentences, options = {}) => {
    const {
        maxSentencesPerParagraph = 2,
        targetMaxChars = 300,
        hardMaxChars = 460,
    } = options;

    if (!Array.isArray(sentences) || sentences.length === 0) return [];

    const chunks = [];
    let buffer = [];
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

        // If adding this sentence would exceed the comfortable reading width, flush first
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

/**
 * Clean & format plain-text article content into readable, boilerplate-free paragraphs.
 */
export const formatPlainTextForReadability = (text) => {
    if (!text) return [];

    // Split on explicit blank lines or single newlines first
    const rawBlocks = String(text)
        .split(/\n+/)
        .map((b) => normalizeBanglaText(b))
        .filter(Boolean);

    // Filter out non-news boilerplate blocks
    const filteredBlocks = rawBlocks.filter((block, idx) => {
        const pos = idx === 0 || idx === rawBlocks.length - 1 ? 'edge' : 'middle';
        return !classifyTextBlock(block, { position: pos }).isBoilerplate;
    });

    const result = [];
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

/**
 * Format cleaned article HTML for optimal readability:
 * 1. Converts `<br><br>` inside `<p>` or leaf `<div>` into proper separate `<p>` tags.
 * 2. Splits overly long plain-text `<p>` walls-of-text (> 300 chars and >= 3 sentences)
 *    into smaller, scannable `<p>` chunks (2 sentences / ~280 chars each).
 * 3. Leaves `<p>` elements with complex inline markup (links, images, spans) untouched
 *    unless they are pure text, so we never corrupt links or formatting.
 */
export const formatArticleHtmlForReadability = (html) => {
    if (!html || typeof html !== 'string') return html;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const root = doc.body;
    if (!root) return html;

    // Step 1: Convert `<br><br>` sequences inside <p> into separate <p> elements
    Array.from(root.querySelectorAll('p')).forEach((p) => {
        if (!root.contains(p)) return;
        if (p.querySelector('img, video, audio, iframe, table, figure')) return;
        if (!/<br\s*\/?>\s*<br\s*\/?>/i.test(p.innerHTML)) return;

        const parts = p.innerHTML
            .split(/(?:<br\s*\/?>\s*){2,}/i)
            .map((part) => part.trim())
            .filter((part) => stripHtmlTags(part).length > 0);

        if (parts.length <= 1) return;

        const fragment = doc.createDocumentFragment();
        for (const part of parts) {
            const newP = doc.createElement('p');
            newP.innerHTML = part;
            fragment.appendChild(newP);
        }
        p.replaceWith(fragment);
    });

    // Step 2: Split long wall-of-text <p> elements into bite-sized readable paragraphs
    Array.from(root.querySelectorAll('p')).forEach((p) => {
        if (!root.contains(p)) return;
        // Skip paragraphs inside blockquotes or figures
        if (p.closest('blockquote, figure, figcaption')) return;
        // Skip paragraphs with child elements (links, images, bold spans) to avoid breaking inline markup
        if (p.children.length > 0) return;

        const text = normalizeBanglaText(p.textContent);
        if (text.length <= 200) return;

        const sentences = splitIntoSentences(text);
        const shouldSplit = sentences.length >= 3 || (sentences.length >= 2 && text.length > 320);
        if (!shouldSplit) return;

        const chunks = chunkSentencesForReadability(sentences);
        if (chunks.length <= 1) return;

        const fragment = doc.createDocumentFragment();
        for (const chunk of chunks) {
            const newP = doc.createElement('p');
            newP.textContent = chunk;
            fragment.appendChild(newP);
        }
        p.replaceWith(fragment);
    });

    return root.innerHTML;
};
