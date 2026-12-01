import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDatabase, resetDatabaseForTests } from './database/index.js';
import { setupTestDatabase } from './database/testHelpers.js';
import {
    getSearchHistory,
    getSearchSuggestions,
    saveSearchHistory,
    searchArticles,
    searchResultToArticle,
} from './search.js';

describe('Full-text search service (SQLite-backed)', () => {
    beforeEach(async () => {
        await setupTestDatabase();
        const db = await getDatabase();
        const now = Date.now();
        await db.execute(
            `INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                'a1',
                'https://example.com/1',
                'prothomalo',
                'প্রথম আলো',
                'বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়',
                'ঢাকায় অনুষ্ঠিত ম্যাচে বাংলাদেশ ক্রিকেট দল দারুণ পারফরম্যান্স করেছে।',
                'ঐতিহাসিক জয় পেল বাংলাদেশ',
                'Sports',
                '2026-12-01T10:00:00Z',
                now - 1000,
                now - 1000,
                '{}',
            ]
        );
        await db.execute(
            `INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                'a2',
                'https://example.com/2',
                'dailystar',
                'The Daily Star',
                'অর্থনীতির নতুন দিগন্ত',
                'এই প্রতিবেদনে বাংলাদেশ ক্রিকেট নিয়ে সামান্য উল্লেখ রয়েছে।',
                'অর্থনীতি প্রতিবেদন',
                'Economy',
                '2026-12-01T12:00:00Z',
                now,
                now,
                '{}',
            ]
        );
    });

    afterEach(async () => {
        await resetDatabaseForTests();
    });

    it('ranks Bengali title matches higher than content-only matches and highlights terms', async () => {
        const res = await searchArticles({
            query: 'ক্রিকেট',
            sortBy: 'relevance',
            highlight: true,
        });

        expect(res.totalCount).toBe(2);
        expect(res.results).toHaveLength(2);
        expect(res.results[0].id).toBe('a1');
        expect(res.results[0].highlightedTitle).toContain('<mark>ক্রিকেট</mark>');
    });

    it('supports category and source filters plus sort order', async () => {
        const filtered = await searchArticles({
            query: 'ক্রিকেট',
            category: 'Economy',
            sourceIds: ['dailystar'],
        });
        expect(filtered.totalCount).toBe(1);
        expect(filtered.results[0].id).toBe('a2');

        const byDate = await searchArticles({
            query: 'ক্রিকেট',
            sortBy: 'dateDesc',
        });
        expect(byDate.results[0].id).toBe('a2');
    });

    it('returns title suggestions and persists search history in SQLite', async () => {
        const suggestions = await getSearchSuggestions('বাংলাদেশ');
        expect(suggestions).toEqual(['বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়']);

        await saveSearchHistory('ক্রিকেট', 2, 'a1');
        const history = await getSearchHistory();
        expect(history).toHaveLength(1);
        expect(history[0].query).toBe('ক্রিকেট');
        expect(history[0].resultCount).toBe(2);
        expect(history[0].selectedResultId).toBe('a1');
    });

    it('converts SearchResult to NewsArticle cleanly', () => {
        const article = searchResultToArticle({
            id: 'a1',
            title: 'Test Title',
            link: 'https://example.com/1',
            pubDate: '2026-12-01T10:00:00Z',
            source: 'Source',
            sourceId: 'src',
            category: 'Tech',
            snippet: 'Snippet text',
            rank: -10,
            highlightedTitle: '<mark>Test</mark> Title',
        });
        expect(article.id).toBe('a1');
        expect(article.title).toBe('Test Title');
        expect(article.category).toBe('Tech');
    });
});
