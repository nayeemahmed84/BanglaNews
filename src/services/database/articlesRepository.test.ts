import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setupTestDatabase, teardownTestDatabase } from './testHelpers.js';
import { getDatabase } from './index.js';
import {
    getFreshCachedArticles,
    upsertArticles,
    updateArticleImage,
    markArticleOpened,
    clearNewsCache,
    getArticleById,
    countCachedArticles,
    mergeFetchedArticles,
    pruneOldArticles,
    DEFAULT_RETENTION_DAYS,
} from './repositories/articlesRepository.js';
import { addBookmark, getBookmarks } from './repositories/bookmarksRepository.js';
import { recordArticleReadInDb, getReadingHistory } from './repositories/readingHistoryRepository.js';
import { saveSettings, getSettings } from './repositories/preferencesRepository.js';

describe('Articles SQLite repository and feed cache (Action 4)', () => {
    beforeEach(async () => {
        await setupTestDatabase();
    });

    afterEach(async () => {
        await teardownTestDatabase();
    });

    it('enforces 24h freshness for date-known and date-unknown articles and sorts newest-first', async () => {
        const now = new Date('2026-11-30T12:00:00Z').getTime();
        const twoHoursAgo = new Date(now - 2 * 3600 * 1000).toISOString();
        const tenHoursAgo = new Date(now - 10 * 3600 * 1000).toISOString();
        const twoDaysAgo = new Date(now - 48 * 3600 * 1000).toISOString();

        await upsertArticles(
            [
                {
                    id: 'older-fresh',
                    title: 'Older Fresh',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: tenHoursAgo,
                    isDateUnknown: false,
                    cachedAt: now,
                    isNew: true,
                    revisions: [{ title: 'v0', content: 'old', updatedAt: now - 1000 }],
                },
                {
                    id: 'newest-fresh',
                    title: 'Newest Fresh',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: twoHoursAgo,
                    isDateUnknown: false,
                    cachedAt: now,
                    isNew: true,
                },
                {
                    id: 'stale-dated',
                    title: 'Stale Dated',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: twoDaysAgo,
                    isDateUnknown: false,
                    cachedAt: now,
                },
                {
                    id: 'undated-fresh',
                    title: 'Undated Fresh',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: null,
                    isDateUnknown: true,
                    cachedAt: now - 3600 * 1000,
                },
                {
                    id: 'undated-stale',
                    title: 'Undated Stale',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: null,
                    isDateUnknown: true,
                    cachedAt: now - 30 * 3600 * 1000,
                },
            ],
            { now, pruneStale: false }
        );

        const fresh = await getFreshCachedArticles({ now });
        expect(fresh.map((a) => a.id)).toEqual(['newest-fresh', 'older-fresh', 'undated-fresh']);
        // Hydrated items are marked cached and not new
        expect(fresh.every((a) => a.isCached === true && a.isNew === false)).toBe(true);
        // Preserves revisions from payload_json
        expect(fresh[1].revisions).toHaveLength(1);
    });

    it('merges fetched articles with revisions, existing images, read status, and undated rules', () => {
        const now = new Date('2026-11-30T12:00:00Z').getTime();
        const prev = [
            {
                id: 'a1',
                title: 'Original Title',
                content: 'Original body',
                image: 'https://example.com/kept.jpg',
                pubDate: '2026-11-30T10:00:00Z',
                isDateUnknown: false,
                cachedAt: now - 60000,
                isNew: true,
                revisions: [],
            },
        ];

        const fetched = [
            {
                id: 'a1',
                title: 'Updated Title',
                content: 'Updated body',
                image: null,
                pubDate: '2026-11-30T10:00:00Z',
                isDateUnknown: false,
            },
            {
                id: 'a2',
                title: 'Undated Story',
                content: 'No date',
                pubDate: null,
                isDateUnknown: true,
            },
        ];

        const merged = mergeFetchedArticles(prev, fetched, {
            readIds: new Set(['a1']),
            isAutoRefresh: false,
            now,
        });

        expect(merged.map((m) => m.id)).toEqual(['a1', 'a2']);
        expect(merged[0].image).toBe('https://example.com/kept.jpg');
        expect(merged[0].isUpdated).toBe(true);
        expect(merged[0].isRead).toBe(true);
        expect(merged[0].isNew).toBe(false);
        expect(merged[0].revisions).toEqual([
            { title: 'Original Title', content: 'Original body', updatedAt: now },
        ]);
        expect(merged[1].isNew).toBe(false);
    });

    it('updates individual article image and opened state without rewriting the whole feed', async () => {
        const now = Date.now();
        await upsertArticles(
            [
                { id: 'x1', title: 'Article 1', image: null, isNew: true, pubDate: new Date(now).toISOString() },
                { id: 'x2', title: 'Article 2', image: null, isNew: true, pubDate: new Date(now).toISOString() },
            ],
            { now, pruneStale: false }
        );

        await updateArticleImage('x1', 'https://cdn.example.com/x1.jpg');
        await markArticleOpened('x1');

        const x1 = await getArticleById('x1');
        const x2 = await getArticleById('x2');
        expect(x1?.image).toBe('https://cdn.example.com/x1.jpg');
        expect(x1?.isNew).toBe(false);
        expect(x1?.isRead).toBe(true);
        expect(x2?.image).toBeNull();
        expect(x2?.isNew).toBe(true);
    });

    it('prunes stale unreferenced articles after 7 days gradually in batches while keeping bookmarked, offline, and history rows', async () => {
        expect(DEFAULT_RETENTION_DAYS).toBe(7);

        const now = new Date('2026-11-30T12:00:00Z').getTime();
        const eightDaysAgo = now - 8 * 24 * 60 * 60 * 1000;
        const fiveDaysAgo = now - 5 * 24 * 60 * 60 * 1000;

        await upsertArticles(
            [
                { id: 'stale-unreferenced-1', title: 'Old 1' },
                { id: 'stale-unreferenced-2', title: 'Old 2' },
                { id: 'stale-unreferenced-3', title: 'Old 3' },
                { id: 'stale-bookmarked', title: 'Old Bookmarked' },
                { id: 'stale-history', title: 'Old History' },
                { id: 'stale-offline', title: 'Old Offline' },
            ],
            { now: eightDaysAgo, pruneStale: false }
        );
        await upsertArticles([{ id: 'within-7-days', title: 'Recent 5d' }], { now: fiveDaysAgo, pruneStale: false });

        await addBookmark('stale-bookmarked');
        await recordArticleReadInDb({ id: 'stale-history', category: 'Tech', source: 'S1' });
        const db = await getDatabase();
        await db.execute(
            'INSERT INTO offline_articles (article_id, saved_at, article_json) VALUES (?, ?, ?)',
            ['stale-offline', eightDaysAgo, JSON.stringify({ id: 'stale-offline', title: 'Old Offline' })]
        );

        // Gradual batch 1 (batchSize = 2) deletes 2 oldest unreferenced rows and reports hasMore: true
        const batch1 = await pruneOldArticles({ now, retentionDays: DEFAULT_RETENTION_DAYS, batchSize: 2 });
        expect(batch1).toEqual({ deletedCount: 2, hasMore: true });

        // Gradual batch 2 deletes the 3rd unreferenced row and reports hasMore: false
        const batch2 = await pruneOldArticles({ now, retentionDays: DEFAULT_RETENTION_DAYS, batchSize: 2 });
        expect(batch2).toEqual({ deletedCount: 1, hasMore: false });

        expect(await getArticleById('stale-unreferenced-1')).toBeNull();
        expect(await getArticleById('stale-unreferenced-2')).toBeNull();
        expect(await getArticleById('stale-unreferenced-3')).toBeNull();
        expect(await getArticleById('within-7-days')).not.toBeNull();
        expect(await getArticleById('stale-bookmarked')).not.toBeNull();
        expect(await getArticleById('stale-history')).not.toBeNull();
        expect(await getArticleById('stale-offline')).not.toBeNull();
    });

    it('clearNewsCache deletes only feed rows and preserves user-owned data', async () => {
        const now = Date.now();
        await upsertArticles([{ id: 'art-1', title: 'Headline' }], { now, pruneStale: false });
        await addBookmark('art-1');
        await recordArticleReadInDb({ id: 'art-1', category: 'World', source: 'BBC' });
        await saveSettings({ theme: 'dark', sources: [], enabledSources: [] });

        await clearNewsCache();

        expect(await countCachedArticles()).toBe(0);
        expect(await getBookmarks()).toEqual(['art-1']);
        expect(Object.keys((await getReadingHistory()).records)).toEqual(['art-1']);
        expect((await getSettings({ theme: 'light', sources: [], enabledSources: [] })).theme).toBe('dark');
    });
});
