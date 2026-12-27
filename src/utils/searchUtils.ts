import type { NewsArticle } from '../types';

/**
 * Invisible formatting characters that frequently appear in scraped/copied UTF-8 text
 * (zero-width space, BOM, soft hyphen, word joiner, LTR/RTL marks) and break matching.
 */
const INVISIBLE_CHARS_RE = /[\u200B\u200E\u200F\uFEFF\u00AD\u2060\u061C]/g;

/**
 * Arabic optional diacritics (harakat/tashkeel) and tatweel (kashida),
 * plus Hebrew niqqud/cantillation marks. Stripping these allows unvocalized
 * queries to match vocalized text (and vice versa) without affecting Indic vowel signs.
 */
const ARABIC_HEBREW_MARKS_RE = /[\u064B-\u065F\u0670\u0640\u0591-\u05C7]/g;

/**
 * Combining diacritical marks (U+0300..U+036F) used by Latin, Greek, Cyrillic, etc.
 * We only strip these after decomposing Latin/Greek/Cyrillic characters so Indic/Bengali/
 * Devanagari/Thai/Korean combining vowel signs are NEVER stripped.
 */
const LATIN_GREEK_CYRILLIC_CHAR_RE = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const COMBINING_DIACRITICS_RE = /[\u0300-\u036F]/g;

/**
 * Scripts that do not separate words with spaces (CJK, Thai, Lao, Khmer, Myanmar).
 */
const NO_SPACE_SCRIPT_RE =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * Smart/curly quotes and localized quote characters normalized to ASCII `"`.
 */
const SMART_DOUBLE_QUOTES_RE = /[\u201C\u201D\u201E\u201F\u00AB\u00BB\u300C\u300D\u300E\u300F]/g;

/**
 * Punctuation characters treated as token separators outside of quoted phrases.
 * Keeps letters, numbers, combining marks (for Bengali/Indic/Arabic/etc.), and emoji intact.
 */
const TOKEN_SEPARATOR_RE = /[*?():^+{}\[\]\\/,;।،؟。、!@#$%&=~`|<>]/g;

/**
 * Normalizes a single Unicode string for consistent, language-agnostic matching:
 * 1. NFKC normalization (composes Bengali/Indic nukta & matra sequences, normalizes fullwidth chars)
 * 2. Strips invisible formatting characters (ZWSP, BOM, soft hyphen, bidi marks)
 * 3. Strips optional Arabic harakat/tatweel and Hebrew niqqud
 * 4. Unicode case folding (`toLowerCase()`)
 * 5. Accent/diacritic folding ONLY for Latin/Greek/Cyrillic characters (preserving Indic/Bengali vowel signs)
 * 6. Normalizes common script-specific foldings (e.g., German ß -> ss, Turkish dotless ı -> i, Arabic alef/yeh/teh marbuta variants)
 * 7. Collapses runs of whitespace
 */
export function normalizeForSearch(text: string): string {
    if (!text) return '';

    let normalized = text
        .normalize('NFKC')
        .replace(INVISIBLE_CHARS_RE, '')
        .replace(ARABIC_HEBREW_MARKS_RE, '');

    // Normalize common Arabic orthographic variants so queries match regardless of hamza/yeh style
    normalized = normalized
        .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627') // آ أ إ ٱ -> ا
        .replace(/\u0649/g, '\u064A') // ى -> ي
        .replace(/\u0629/g, '\u0647'); // ة -> ه

    // Case fold with Turkish İ/ı and German ß handling
    normalized = normalized
        .replace(/\u0130/g, 'i') // İ -> i
        .replace(/\u0131/g, 'i') // ı -> i
        .toLowerCase()
        .replace(/\u00DF/g, 'ss'); // ß -> ss

    // Fold combining diacritics ONLY on Latin/Greek/Cyrillic characters
    let out = '';
    for (const ch of normalized) {
        if (LATIN_GREEK_CYRILLIC_CHAR_RE.test(ch)) {
            out += ch.normalize('NFD').replace(COMBINING_DIACRITICS_RE, '');
        } else {
            out += ch;
        }
    }

    return out.replace(/\s+/g, ' ').trim();
}

/**
 * Returns true if the text contains characters from scripts that don't use spaces between words
 * (e.g., Chinese, Japanese, Thai, Lao, Khmer, Myanmar).
 */
export function hasNoSpaceScript(text: string): boolean {
    return NO_SPACE_SCRIPT_RE.test(text);
}

export interface ParsedSearchQuery {
    raw: string;
    /** Groups connected by OR; within each group, all terms are connected by AND. */
    orGroups: string[][];
    /** Terms/phrases that must NOT appear in matching documents (from `-term` / `-"phrase"`). */
    excluded: string[];
    /** All positive terms/phrases flattened (normalized, deduplicated) for scoring & highlighting. */
    positiveTerms: string[];
    /** Exact quoted phrases (normalized) for phrase-match bonus scoring. */
    phrases: string[];
}

/**
 * Parses a user search query into structured AND/OR groups, quoted phrases, and `-excluded` terms.
 * Handles any UTF-8 language, smart quotes, unclosed quotes, and arbitrary punctuation without throwing.
 */
export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
    const raw = typeof rawQuery === 'string' ? rawQuery : '';
    const trimmed = raw.trim();
    if (!trimmed) {
        return { raw, orGroups: [], excluded: [], positiveTerms: [], phrases: [] };
    }

    const withNormalizedQuotes = trimmed.replace(SMART_DOUBLE_QUOTES_RE, '"');

    interface RawToken {
        value: string;
        isPhrase: boolean;
        isExcluded: boolean;
        isOrOperator: boolean;
    }

    const tokens: RawToken[] = [];
    const len = withNormalizedQuotes.length;
    let i = 0;

    while (i < len) {
        while (i < len && /\s/.test(withNormalizedQuotes[i])) i++;
        if (i >= len) break;

        let isExcluded = false;
        if (
            withNormalizedQuotes[i] === '-' &&
            i + 1 < len &&
            !/\s/.test(withNormalizedQuotes[i + 1])
        ) {
            isExcluded = true;
            i++;
        }

        if (withNormalizedQuotes[i] === '"') {
            i++; // consume opening quote
            const start = i;
            while (i < len && withNormalizedQuotes[i] !== '"') i++;
            const phraseRaw = withNormalizedQuotes.slice(start, i);
            if (i < len && withNormalizedQuotes[i] === '"') i++; // consume closing quote

            const normalizedPhrase = normalizeForSearch(phraseRaw);
            if (normalizedPhrase) {
                tokens.push({
                    value: normalizedPhrase,
                    isPhrase: true,
                    isExcluded,
                    isOrOperator: false,
                });
            }
        } else {
            const start = i;
            while (i < len && !/\s/.test(withNormalizedQuotes[i]) && withNormalizedQuotes[i] !== '"') {
                i++;
            }
            const chunk = withNormalizedQuotes.slice(start, i);

            if (!isExcluded && (chunk === 'OR' || chunk === '|')) {
                tokens.push({ value: 'OR', isPhrase: false, isExcluded: false, isOrOperator: true });
                continue;
            }

            if (!isExcluded && chunk === 'AND') {
                // Explicit AND is the default combiner; skip operator token
                continue;
            }

            // Split on non-word punctuation while keeping hyphenated compounds or stripping lone punctuation
            const cleanedParts = chunk
                .replace(TOKEN_SEPARATOR_RE, ' ')
                .split(/\s+/)
                .map((part) => part.replace(/^-+|-+$/g, ''))
                .map((part) => normalizeForSearch(part))
                .filter(Boolean);

            for (const part of cleanedParts) {
                tokens.push({
                    value: part,
                    isPhrase: false,
                    isExcluded,
                    isOrOperator: false,
                });
            }
        }
    }

    const orGroups: string[][] = [];
    let currentGroup: string[] = [];
    const excludedSet = new Set<string>();
    const positiveSet = new Set<string>();
    const phrasesSet = new Set<string>();

    for (const token of tokens) {
        if (token.isOrOperator) {
            if (currentGroup.length > 0) {
                orGroups.push(currentGroup);
                currentGroup = [];
            }
            continue;
        }

        if (token.isExcluded) {
            excludedSet.add(token.value);
            continue;
        }

        currentGroup.push(token.value);
        positiveSet.add(token.value);
        if (token.isPhrase) {
            phrasesSet.add(token.value);
        }
    }

    if (currentGroup.length > 0) {
        orGroups.push(currentGroup);
    }

    return {
        raw,
        orGroups,
        excluded: Array.from(excludedSet),
        positiveTerms: Array.from(positiveSet),
        phrases: Array.from(phrasesSet),
    };
}

export interface SearchableDocument {
    title?: string | null;
    shortContent?: string | null;
    content?: string | null;
    source?: string | null;
    sourceId?: string | null;
    category?: string | null;
    author?: string | null;
}

export interface MatchScore {
    /** True if the document strictly satisfies the parsed query (AND/OR/NOT). */
    strictMatch: boolean;
    /** True if the document matches at least one positive term and violates no exclusions. */
    partialMatch: boolean;
    /** Number of distinct positive terms matched. */
    matchedTerms: number;
    /** Negative BM25-like score (more negative = higher relevance). */
    rank: number;
}

function isWordBoundaryMatch(haystack: string, term: string): boolean {
    let idx = haystack.indexOf(term);
    while (idx !== -1) {
        const beforeOk = idx === 0 || haystack[idx - 1] === ' ';
        const afterIdx = idx + term.length;
        const afterOk = afterIdx >= haystack.length || haystack[afterIdx] === ' ';
        if (beforeOk && afterOk) return true;
        if (beforeOk) return true; // prefix match at word start
        idx = haystack.indexOf(term, idx + 1);
    }
    return false;
}

function countOccurrences(haystack: string, term: string, maxCount = 5): number {
    if (!haystack || !term) return 0;
    let count = 0;
    let pos = 0;
    while (count < maxCount) {
        const idx = haystack.indexOf(term, pos);
        if (idx === -1) break;
        count++;
        pos = idx + term.length;
    }
    return count;
}

/**
 * Evaluates a document against a parsed query with weighted multi-field scoring.
 */
export function scoreDocumentMatch(doc: SearchableDocument, parsed: ParsedSearchQuery): MatchScore {
    if (parsed.positiveTerms.length === 0) {
        return { strictMatch: false, partialMatch: false, matchedTerms: 0, rank: 0 };
    }

    const title = normalizeForSearch(doc.title || '');
    const shortContent = normalizeForSearch(doc.shortContent || '');
    const content = normalizeForSearch(doc.content || '');
    const source = normalizeForSearch(doc.source || '');
    const sourceId = normalizeForSearch(doc.sourceId || '');
    const category = normalizeForSearch(doc.category || '');
    const author = normalizeForSearch(doc.author || '');

    const combined = `${title} ${shortContent} ${content} ${source} ${sourceId} ${category} ${author}`;

    // Exclusions are always enforced
    for (const ex of parsed.excluded) {
        if (combined.includes(ex)) {
            return { strictMatch: false, partialMatch: false, matchedTerms: 0, rank: 0 };
        }
    }

    const strictMatch = parsed.orGroups.some(
        (group) => group.length > 0 && group.every((term) => combined.includes(term))
    );

    let matchedTerms = 0;
    let score = 0;

    for (const term of parsed.positiveTerms) {
        let termMatched = false;

        if (title.includes(term)) {
            termMatched = true;
            const occ = countOccurrences(title, term, 3);
            score -= 10 * (1 + 0.25 * (occ - 1));
            if (isWordBoundaryMatch(title, term)) score -= 3;
            if (title.startsWith(term)) score -= 2;
        }
        if (shortContent.includes(term)) {
            termMatched = true;
            score -= 3.5;
            if (isWordBoundaryMatch(shortContent, term)) score -= 1;
        }
        if (content.includes(term)) {
            termMatched = true;
            const occ = countOccurrences(content, term, 5);
            score -= 2 * (1 + 0.2 * (occ - 1));
            if (isWordBoundaryMatch(content, term)) score -= 0.5;
        }
        if (source.includes(term) || sourceId.includes(term)) {
            termMatched = true;
            score -= 2;
        }
        if (category.includes(term)) {
            termMatched = true;
            score -= 1.5;
        }
        if (author.includes(term)) {
            termMatched = true;
            score -= 1.5;
        }

        if (termMatched) {
            matchedTerms++;
        }
    }

    if (matchedTerms === 0) {
        return { strictMatch: false, partialMatch: false, matchedTerms: 0, rank: 0 };
    }

    // Coverage bonus: documents matching all terms or an exact phrase rank distinctly higher
    if (strictMatch) {
        score -= 15;
    }
    const coverageRatio = matchedTerms / parsed.positiveTerms.length;
    score -= coverageRatio * 8;

    for (const phrase of parsed.phrases) {
        if (title.includes(phrase)) score -= 8;
        else if (shortContent.includes(phrase) || content.includes(phrase)) score -= 4;
    }

    return {
        strictMatch,
        partialMatch: true,
        matchedTerms,
        rank: score,
    };
}

/**
 * Filters and ranks an in-memory array of articles using robust UTF-8 multilingual matching.
 * Uses strict AND matching first; if 0 articles match strictly, gracefully falls back to
 * partial-match results ranked by term coverage and relevance.
 */
export function filterAndRankArticles<T extends SearchableDocument>(
    articles: readonly T[],
    rawQuery: string
): T[] {
    const parsed = parseSearchQuery(rawQuery);
    if (parsed.positiveTerms.length === 0) {
        return [...articles];
    }

    const strictMatches: { item: T; rank: number }[] = [];
    const partialMatches: { item: T; rank: number; matchedTerms: number }[] = [];

    for (const item of articles) {
        const score = scoreDocumentMatch(item, parsed);
        if (score.strictMatch) {
            strictMatches.push({ item, rank: score.rank });
        } else if (score.partialMatch) {
            partialMatches.push({ item, rank: score.rank, matchedTerms: score.matchedTerms });
        }
    }

    if (strictMatches.length > 0) {
        strictMatches.sort((a, b) => a.rank - b.rank);
        return strictMatches.map((m) => m.item);
    }

    partialMatches.sort((a, b) => {
        if (b.matchedTerms !== a.matchedTerms) return b.matchedTerms - a.matchedTerms;
        return a.rank - b.rank;
    });
    return partialMatches.map((m) => m.item);
}

/**
 * Checks whether an article matches any of a list of topic strings using Unicode-normalized matching.
 */
export function matchesAnyTopic(article: Pick<NewsArticle, 'title' | 'content' | 'shortContent' | 'category'>, topics: readonly string[]): boolean {
    if (!topics.length) return false;
    const text = normalizeForSearch(
        `${article.title || ''} ${article.shortContent || ''} ${article.content || ''} ${article.category || ''}`
    );
    return topics.some((topic) => {
        const normTopic = normalizeForSearch(topic);
        return normTopic.length > 0 && text.includes(normTopic);
    });
}

/**
 * Escapes HTML special characters safely.
 */
export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Builds a character-level normalized string along with a mapping from each index in the
 * normalized string back to its UTF-16 [start, end) range in the original string.
 * This enables accurate Unicode/diacritic/case-insensitive highlighting and snippet centering
 * without corrupting HTML entities or splitting UTF-16 surrogate pairs.
 */
function buildNormalizedIndexMap(original: string): {
    normalized: string;
    ranges: [number, number][];
} {
    // Work on NFC-friendly grapheme/codepoint segments
    const chars: string[] = [];
    const ranges: [number, number][] = [];

    let offset = 0;
    for (const cp of original) {
        const nextOffset = offset + cp.length;

        // Skip invisible formatting characters and Arabic/Hebrew optional marks
        if (INVISIBLE_CHARS_RE.test(cp)) {
            INVISIBLE_CHARS_RE.lastIndex = 0;
            offset = nextOffset;
            continue;
        }
        if (ARABIC_HEBREW_MARKS_RE.test(cp)) {
            ARABIC_HEBREW_MARKS_RE.lastIndex = 0;
            // Attach to previous character's end range if present so highlights cover vocalization marks
            if (ranges.length > 0) {
                ranges[ranges.length - 1][1] = nextOffset;
            }
            offset = nextOffset;
            continue;
        }

        // Skip Latin/Greek/Cyrillic combining diacritics in decomposed text (e.g. e + \u0301)
        if (COMBINING_DIACRITICS_RE.test(cp)) {
            COMBINING_DIACRITICS_RE.lastIndex = 0;
            if (ranges.length > 0) {
                ranges[ranges.length - 1][1] = nextOffset;
            }
            offset = nextOffset;
            continue;
        }

        let folded = cp.normalize('NFKC');
        folded = folded
            .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
            .replace(/\u0649/g, '\u064A')
            .replace(/\u0629/g, '\u0647')
            .replace(/\u0130/g, 'i')
            .replace(/\u0131/g, 'i')
            .toLowerCase()
            .replace(/\u00DF/g, 'ss');

        if (LATIN_GREEK_CYRILLIC_CHAR_RE.test(folded)) {
            folded = folded.normalize('NFD').replace(COMBINING_DIACRITICS_RE, '');
        }

        // Collapse whitespace runs to a single space
        if (/\s/.test(folded)) {
            if (chars.length > 0 && chars[chars.length - 1] !== ' ') {
                chars.push(' ');
                ranges.push([offset, nextOffset]);
            }
        } else {
            for (const fch of folded) {
                chars.push(fch);
                ranges.push([offset, nextOffset]);
            }
        }

        offset = nextOffset;
    }

    return { normalized: chars.join(''), ranges };
}

/**
 * Truncates text cleanly by Unicode code points (never splitting surrogate pairs / emoji).
 */
export function truncateCodePoints(text: string, maxCodePoints: number): string {
    const cps = Array.from(text);
    if (cps.length <= maxCodePoints) return text;
    return `${cps.slice(0, maxCodePoints).join('').trimEnd()}…`;
}

/**
 * Extracts a context-aware plain-text snippet centered around the first matching term.
 * Falls back to `shortContent` or the beginning of `content` when no term appears in `content`.
 */
export function buildContextSnippet(
    content: string,
    shortContent: string,
    terms: readonly string[],
    maxChars = 200
): string {
    const cleanContent = (content || '').trim();
    const cleanShort = (shortContent || '').trim();

    if (!cleanContent) {
        return truncateCodePoints(cleanShort, maxChars);
    }

    const normalizedTerms = terms.map((t) => normalizeForSearch(t)).filter(Boolean);
    if (normalizedTerms.length > 0) {
        const { normalized, ranges } = buildNormalizedIndexMap(cleanContent);
        let bestNormIdx = -1;

        for (const term of normalizedTerms) {
            const idx = normalized.indexOf(term);
            if (idx !== -1 && (bestNormIdx === -1 || idx < bestNormIdx)) {
                bestNormIdx = idx;
            }
        }

        if (bestNormIdx !== -1 && ranges[bestNormIdx]) {
            const origStart = ranges[bestNormIdx][0];
            // Build a window of code points around origStart
            const cps = Array.from(cleanContent);
            // Convert UTF-16 offset to code-point index
            let cpIdx = 0;
            let utf16Pos = 0;
            while (cpIdx < cps.length && utf16Pos < origStart) {
                utf16Pos += cps[cpIdx].length;
                cpIdx++;
            }

            const beforeContext = Math.floor(maxChars * 0.35);
            let startCp = Math.max(0, cpIdx - beforeContext);
            let endCp = Math.min(cps.length, startCp + maxChars);
            if (endCp - startCp < maxChars && startCp > 0) {
                startCp = Math.max(0, endCp - maxChars);
            }

            // Snap start/end to word boundaries when there is whitespace nearby
            if (startCp > 0) {
                for (let s = startCp; s < Math.min(cpIdx, startCp + 20); s++) {
                    if (/\s/.test(cps[s])) {
                        startCp = s + 1;
                        break;
                    }
                }
            }
            if (endCp < cps.length) {
                for (let e = endCp; e > Math.max(cpIdx + 1, endCp - 20); e--) {
                    if (/\s/.test(cps[e])) {
                        endCp = e;
                        break;
                    }
                }
            }

            const slice = cps.slice(startCp, endCp).join('').trim();
            const prefix = startCp > 0 ? '…' : '';
            const suffix = endCp < cps.length ? '…' : '';
            return `${prefix}${slice}${suffix}`;
        }
    }

    if (cleanShort) {
        return truncateCodePoints(cleanShort, maxChars);
    }
    return truncateCodePoints(cleanContent, maxChars);
}

export interface HighlightSegment {
    text: string;
    matched: boolean;
}

/**
 * Extracts normalized positive search terms from a raw query string for highlighting.
 * Excludes `-negated` terms, boolean operators (`OR`, `AND`), and lone punctuation.
 */
export function extractHighlightTerms(rawQuery: string): string[] {
    if (!rawQuery?.trim()) return [];
    return parseSearchQuery(rawQuery).positiveTerms;
}

/**
 * Finds merged UTF-16 [start, end) match spans in `text` for normalized `terms`.
 */
function findMatchSpans(text: string, terms: readonly string[]): [number, number][] {
    if (!text) return [];
    const normalizedTerms = Array.from(
        new Set(terms.map((t) => normalizeForSearch(t)).filter(Boolean))
    ).sort((a, b) => b.length - a.length); // longest terms first

    if (normalizedTerms.length === 0) {
        return [];
    }

    const { normalized, ranges } = buildNormalizedIndexMap(text);
    if (!normalized || ranges.length === 0) {
        return [];
    }

    const matchSpans: [number, number][] = [];
    for (const term of normalizedTerms) {
        let pos = 0;
        while (pos < normalized.length) {
            const idx = normalized.indexOf(term, pos);
            if (idx === -1) break;
            const endNormIdx = idx + term.length - 1;
            if (ranges[idx] && ranges[endNormIdx]) {
                matchSpans.push([ranges[idx][0], ranges[endNormIdx][1]]);
            }
            pos = idx + term.length;
        }
    }

    if (matchSpans.length === 0) {
        return [];
    }

    // Merge overlapping or adjacent spans
    matchSpans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged: [number, number][] = [];
    for (const span of matchSpans) {
        const last = merged[merged.length - 1];
        if (!last || span[0] > last[1]) {
            merged.push([span[0], span[1]]);
        } else if (span[1] > last[1]) {
            last[1] = span[1];
        }
    }
    return merged;
}

/**
 * Splits `text` into plain-text segments marked as matched or unmatched for safe React rendering
 * (avoids `dangerouslySetInnerHTML` and DOMPurify overhead).
 */
export function splitTextBySearchTerms(text: string, terms: readonly string[]): HighlightSegment[] {
    if (!text) return [];
    const merged = findMatchSpans(text, terms);
    if (merged.length === 0) {
        return [{ text, matched: false }];
    }

    const segments: HighlightSegment[] = [];
    let cursor = 0;
    for (const [start, end] of merged) {
        if (start > cursor) {
            segments.push({ text: text.slice(cursor, start), matched: false });
        }
        segments.push({ text: text.slice(start, end), matched: true });
        cursor = end;
    }
    if (cursor < text.length) {
        segments.push({ text: text.slice(cursor), matched: false });
    }
    return segments;
}

/**
 * Highlights matching terms in `text` using `<mark>...</mark>` while safely HTML-escaping
 * all non-tag text. Works across Unicode case folding, NFC/NFD normalization, diacritics,
 * Arabic harakat, CJK, Bengali, and never corrupts HTML entities like `&amp;`.
 */
export function highlightSearchTerms(text: string, terms: readonly string[]): string {
    if (!text) return '';
    const merged = findMatchSpans(text, terms);
    if (merged.length === 0) {
        return escapeHtml(text);
    }

    // Reconstruct HTML with escaped segments and <mark> tags
    let html = '';
    let cursor = 0;
    for (const [start, end] of merged) {
        if (start > cursor) {
            html += escapeHtml(text.slice(cursor, start));
        }
        html += `<mark>${escapeHtml(text.slice(start, end))}</mark>`;
        cursor = end;
    }
    if (cursor < text.length) {
        html += escapeHtml(text.slice(cursor));
    }
    return html;
}
