import { describe, expect, it } from 'vitest';
import {
    buildContextSnippet,
    extractHighlightTerms,
    filterAndRankArticles,
    highlightSearchTerms,
    matchesAnyTopic,
    normalizeForSearch,
    parseSearchQuery,
    splitTextBySearchTerms,
} from './searchUtils';

describe('searchUtils — UTF-8 multilingual normalization & robust query engine', () => {
    it('normalizes Bengali decomposed sequences and strips invisible chars without losing vowel signs', () => {
        // Decomposed য় (য + ়) and ো (ে + া) plus zero-width space
        const decomposed = 'বাং\u200Bলাদ\u09C7\u09BE শ\u09AF\u09BC';
        const composed = 'বাংলাদো শয়';
        expect(normalizeForSearch(decomposed)).toBe(normalizeForSearch(composed));

        // Essential Bengali vowel signs must remain distinct
        expect(normalizeForSearch('কাজ')).not.toBe(normalizeForSearch('কীজ'));
        expect(normalizeForSearch('কলম')).not.toBe(normalizeForSearch('কালম'));
    });

    it('folds Latin/Greek/Cyrillic case & diacritics and Arabic harakat/orthography', () => {
        expect(normalizeForSearch('Café & Résumé')).toBe('cafe & resume');
        expect(normalizeForSearch('e\u0301cole')).toBe('ecole');
        expect(normalizeForSearch('Straße')).toBe('strasse');
        expect(normalizeForSearch('İstanbul')).toBe('istanbul');
        expect(normalizeForSearch('Москва')).toBe('москва');
        expect(normalizeForSearch('Αθήνα')).toBe('αθηνα');
        expect(normalizeForSearch('مَدْرَسَة إسلامية')).toBe(normalizeForSearch('مدرسه اسلاميه'));
        // Fullwidth Latin & CJK space
        expect(normalizeForSearch('ＡＢＣ\u3000東京')).toBe('abc 東京');
    });

    it('parses quoted phrases, smart quotes, OR groups, exclusions, and malformed punctuation safely', () => {
        const parsed = parseSearchQuery('“ঢাকা মেট্রো” রেল -যানজট OR বাস');
        expect(parsed.orGroups).toEqual([['ঢাকা মেট্রো', 'রেল'], ['বাস']]);
        expect(parsed.excluded).toEqual(['যানজট']);
        expect(parsed.phrases).toEqual(['ঢাকা মেট্রো']);

        // Malformed / punctuation-only queries never throw and produce empty terms
        expect(parseSearchQuery('""***()::---').positiveTerms).toEqual([]);
        expect(parseSearchQuery('   ').positiveTerms).toEqual([]);

        // Unclosed quote is handled gracefully
        const unclosed = parseSearchQuery('"climate change');
        expect(unclosed.phrases).toEqual(['climate change']);
    });

    it('filters and ranks articles across many UTF-8 scripts (Bengali, CJK, Arabic, Hindi, Cyrillic, Thai, French, Emoji)', () => {
        const docs = [
            { id: 'bn', title: 'বাংলাদেশ ক্রিকেট দলের জয়', content: 'ঢাকায় দারুণ ম্যাচ হয়েছে।', source: 'প্রথম আলো' },
            { id: 'zh', title: '人工智能发展迅速', content: '北京召开了机器学习大会。', source: '新华社' },
            { id: 'ja', title: '東京オリンピック開催', content: '日本のスポーツニュース。', source: 'NHK' },
            { id: 'ko', title: '한국 경제 성장 전망', content: '서울에서 발표된 보고서.', source: 'KBS' },
            { id: 'ar', title: 'مَدْرَسَة جديدة في القاهرة', content: 'أخبار التعليم العربي.', source: 'الجزيرة' },
            { id: 'hi', title: 'भारत में नई तकनीक', content: 'दिल्ली में सम्मेलन।', source: 'BBC Hindi' },
            { id: 'ru', title: 'Москва и наука', content: 'Новости России.', source: 'TASS' },
            { id: 'th', title: 'ข่าวเศรษฐกิจประเทศไทย', content: 'ตลาดหุ้นไทย', source: 'ThaiPBS' },
            { id: 'fr', title: 'Café & Résumé à Montréal', content: 'Économie mondiale.', source: 'Le Monde' },
            { id: 'em', title: '🚀 SpaceX launch success', content: 'Rocket reached orbit.', source: 'SpaceNews' },
        ];

        // Multi-word non-adjacent Bengali match
        expect(filterAndRankArticles(docs, 'বাংলাদেশ জয়').map((d) => d.id)).toEqual(['bn']);
        // CJK mid-word match
        expect(filterAndRankArticles(docs, '智能').map((d) => d.id)).toEqual(['zh']);
        // Japanese Katakana mid-word match
        expect(filterAndRankArticles(docs, 'オリンピック').map((d) => d.id)).toEqual(['ja']);
        // Korean Hangul
        expect(filterAndRankArticles(docs, '경제').map((d) => d.id)).toEqual(['ko']);
        // Arabic without harakat matching vocalized text
        expect(filterAndRankArticles(docs, 'مدرسة القاهرة').map((d) => d.id)).toEqual(['ar']);
        // Hindi / Devanagari
        expect(filterAndRankArticles(docs, 'तकनीक').map((d) => d.id)).toEqual(['hi']);
        // Cyrillic case-insensitive
        expect(filterAndRankArticles(docs, 'москва').map((d) => d.id)).toEqual(['ru']);
        // Thai no-space substring
        expect(filterAndRankArticles(docs, 'ประเทศไทย').map((d) => d.id)).toEqual(['th']);
        // French accent-insensitive
        expect(filterAndRankArticles(docs, 'cafe montreal').map((d) => d.id)).toEqual(['fr']);
        // Emoji search
        expect(filterAndRankArticles(docs, '🚀').map((d) => d.id)).toEqual(['em']);
        // Exclusion
        expect(filterAndRankArticles(docs, 'বাংলাদেশ -ক্রিকেট')).toEqual([]);
    });

    it('gracefully falls back to partial match when strict AND matches nothing', () => {
        const docs = [
            { id: '1', title: 'বাংলাদেশ ক্রিকেট', content: 'খেলাধুলা' },
            { id: '2', title: 'অর্থনীতি খবর', content: 'বাজার' },
        ];
        // "ক্রিকেট" matches doc 1, "মহাশূন্য" matches nothing -> fallback returns doc 1
        expect(filterAndRankArticles(docs, 'ক্রিকেট মহাশূন্য').map((d) => d.id)).toEqual(['1']);
    });

    it('highlights Unicode/diacritic matches safely without corrupting HTML entities', () => {
        // Searching "amp" must NOT corrupt `&amp;` entity!
        const html1 = highlightSearchTerms('R&D & amp testing <script>', ['amp']);
        expect(html1).toContain('R&amp;D &amp; <mark>amp</mark> testing &lt;script&gt;');

        // Diacritic-insensitive highlighting preserves original accented characters
        const html2 = highlightSearchTerms('Café à Montréal', ['cafe', 'montreal']);
        expect(html2).toBe('<mark>Café</mark> à <mark>Montréal</mark>');

        // Cyrillic case-insensitive highlighting
        const html3 = highlightSearchTerms('Москва сегодня', ['москва']);
        expect(html3).toBe('<mark>Москва</mark> сегодня');
    });

    it('builds context-aware snippets centered around distant matches without splitting emoji', () => {
        const longText = `${'ক'.repeat(250)} বাংলাদেশ ক্রিকেট 🚀 জয় ${'খ'.repeat(250)}`;
        const snippet = buildContextSnippet(longText, '', ['ক্রিকেট'], 80);
        expect(snippet).toContain('ক্রিকেট');
        expect(snippet.startsWith('…')).toBe(true);
        expect(snippet.endsWith('…')).toBe(true);
        // Ensure no lone UTF-16 surrogates
        expect(snippet).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    });

    it('matches followed topics with Unicode normalization', () => {
        const article = {
            title: 'Café opening in ঢাকা',
            content: 'Details inside',
            shortContent: '',
            category: 'Lifestyle',
        };
        expect(matchesAnyTopic(article, ['cafe'])).toBe(true);
        expect(matchesAnyTopic(article, ['ঢাকা'])).toBe(true);
        expect(matchesAnyTopic(article, ['ফুটবল'])).toBe(false);
    });

    it('extracts only positive highlight terms (excludes negated terms and boolean operators)', () => {
        expect(extractHighlightTerms('')).toEqual([]);
        expect(extractHighlightTerms('   ')).toEqual([]);
        expect(extractHighlightTerms('"ঢাকা মেট্রো" রেল -যানজট OR বাস AND স্টেশন')).toEqual([
            'ঢাকা মেট্রো',
            'রেল',
            'বাস',
            'স্টেশন',
        ]);
    });

    it('splits text into safe highlight segments preserving original Unicode casing and diacritics', () => {
        expect(splitTextBySearchTerms('Café à Montréal', ['cafe', 'montreal'])).toEqual([
            { text: 'Café', matched: true },
            { text: ' à ', matched: false },
            { text: 'Montréal', matched: true },
        ]);

        // Overlapping terms are merged cleanly
        expect(splitTextBySearchTerms('বাংলাদেশ ক্রিকেট', ['বাংলা', 'বাংলাদেশ'])).toEqual([
            { text: 'বাংলাদেশ', matched: true },
            { text: ' ক্রিকেট', matched: false },
        ]);

        // Empty terms return single unmatched segment
        expect(splitTextBySearchTerms('Hello <world>', [])).toEqual([
            { text: 'Hello <world>', matched: false },
        ]);
    });
});
