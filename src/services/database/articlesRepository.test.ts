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
    pruneExpiredCaches,
    maybeVacuumDatabase,
    DEFAULT_RETENTION_DAYS,
    DEFAULT_FEED_FRESHNESS_MS,
} from './repositories/articlesRepository.js';
import { addBookmark, getBookmarks } from './repositories/bookmarksRepository.js';
import { recordArticleReadInDb, getReadingHistory } from './repositories/readingHistoryRepository.js';
import { saveSettings, getSettings, getPreference, PREFERENCE_KEYS } from './repositories/preferencesRepository.js';
import { saveSummaryToDb, getSummaryFromDb, countSummaryCacheEntries } from './repositories/summaryCacheRepository.js';
import { setImageCacheEntryInDb, countImageCacheEntries } from './repositories/imageCacheRepository.js';
import { saveFeedHttpCache, getFeedHttpCache } from './repositories/scraperProfileRepository.js';
import { upsertArticleEmbeddings, countArticleEmbeddings, getAiCacheEntry } from './repositories/aiRepository.js';

describe('Articles SQLite repository and feed cache (Action 4)', () => {
    beforeEach(async () => {
        await setupTestDatabase();
    });

    afterEach(async () => {
        await teardownTestDatabase();
    });

    it('enforces 3-day freshness for date-known and date-unknown articles and sorts newest-first', async () => {
        expect(DEFAULT_FEED_FRESHNESS_MS).toBe(3 * 24 * 60 * 60 * 1000);
        const now = new Date('2026-11-30T12:00:00Z').getTime();
        const twoHoursAgo = new Date(now - 2 * 3600 * 1000).toISOString();
        const twoDaysAgo = new Date(now - 48 * 3600 * 1000).toISOString();
        const fourDaysAgo = new Date(now - 96 * 3600 * 1000).toISOString();

        await upsertArticles(
            [
                {
                    id: 'older-fresh',
                    title: 'Older Fresh (2d)',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: twoDaysAgo,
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
                    title: 'Stale Dated (4d)',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: fourDaysAgo,
                    isDateUnknown: false,
                    cachedAt: now,
                },
                {
                    id: 'undated-fresh',
                    title: 'Undated Fresh (2d)',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: null,
                    isDateUnknown: true,
                    cachedAt: now - 48 * 3600 * 1000,
                },
                {
                    id: 'undated-stale',
                    title: 'Undated Stale (4d)',
                    sourceId: 's1',
                    source: 'S1',
                    pubDate: null,
                    isDateUnknown: true,
                    cachedAt: now - 96 * 3600 * 1000,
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

    it('prunes stale articles (including read ones) after retentionDays while keeping reading_history metadata, bookmarks, and offline rows', async () => {
        expect(DEFAULT_RETENTION_DAYS).toBe(3);

        const now = new Date('2026-11-30T12:00:00Z').getTime();
        const fourDaysAgo = now - 4 * 24 * 60 * 60 * 1000;
        const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;

        await upsertArticles(
            [
                { id: 'stale-unreferenced-1', title: 'Old 1' },
                { id: 'stale-unreferenced-2', title: 'Old 2' },
                { id: 'stale-bookmarked', title: 'Old Bookmarked' },
                { id: 'stale-history', title: 'OldHistoryUniqueToken' },
                { id: 'stale-offline', title: 'Old Offline' },
            ],
            { now: fourDaysAgo, pruneStale: false }
        );
        // Also insert an article recently seen, but published 4 days ago (must still be pruned!)
        await upsertArticles(
            [
                { id: 'stale-by-pubdate', title: 'Old PubDate', pubDate: new Date(fourDaysAgo).toISOString(), isDateUnknown: false },
                { id: 'within-3-days', title: 'Recent 2d', pubDate: new Date(twoDaysAgo).toISOString(), isDateUnknown: false },
            ],
            { now: twoDaysAgo, pruneStale: false }
        );

        await addBookmark('stale-bookmarked');
        await recordArticleReadInDb({ id: 'stale-history', category: 'Tech', source: 'S1' });
        const db = await getDatabase();
        await db.execute(
            'INSERT INTO offline_articles (article_id, saved_at, article_json) VALUES (?, ?, ?)',
            ['stale-offline', fourDaysAgo, JSON.stringify({ id: 'stale-offline', title: 'Old Offline' })]
        );

        // Gradual batch 1 (batchSize = 2) deletes 2 oldest eligible rows and reports hasMore: true
        const batch1 = await pruneOldArticles({ now, retentionDays: DEFAULT_RETENTION_DAYS, batchSize: 2 });
        expect(batch1).toEqual({ deletedCount: 2, hasMore: true });

        // Gradual batch 2 deletes the remaining 2 eligible rows (stale-history + stale-by-pubdate);
        // batchSize === deletedCount signals the scheduler to verify completion on the next batch.
        const batch2 = await pruneOldArticles({ now, retentionDays: DEFAULT_RETENTION_DAYS, batchSize: 2 });
        expect(batch2).toEqual({ deletedCount: 2, hasMore: true });

        const batch3 = await pruneOldArticles({ now, retentionDays: DEFAULT_RETENTION_DAYS, batchSize: 2 });
        expect(batch3).toEqual({ deletedCount: 0, hasMore: false });

        expect(await getArticleById('stale-unreferenced-1')).toBeNull();
        expect(await getArticleById('stale-unreferenced-2')).toBeNull();
        expect(await getArticleById('stale-by-pubdate')).toBeNull();
        expect(await getArticleById('stale-history')).toBeNull();

        // When FTS5 is available (Tauri desktop SQLite), the AFTER DELETE trigger removes the FTS entry too
        const ftsMeta = await db.select<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'articles_fts'"
        );
        if (ftsMeta.length > 0) {
            const ftsRows = await db.select<{ title: string }>(
                'SELECT title FROM articles_fts WHERE articles_fts MATCH ?',
                ['OldHistoryUniqueToken']
            );
            expect(ftsRows).toHaveLength(0);
        }

        // Lightweight reading_history metadata remains intact for stats and read state
        const history = await getReadingHistory();
        expect(history.records['stale-history']).toBeTruthy();

        // Active, bookmarked, and offline articles remain protected
        expect(await getArticleById('within-3-days')).not.toBeNull();
        expect(await getArticleById('stale-bookmarked')).not.toBeNull();
        expect(await getArticleById('stale-offline')).not.toBeNull();
    });

    it('prunes secondary caches (summary_cache, image_cache, feed_http_cache, article_embeddings, ai_cache)', async () => {
        const now = new Date('2026-11-30T12:00:00Z').getTime();
        const fourDaysAgo = now - 4 * 24 * 60 * 60 * 1000;
        const oneDayAgo = now - 24 * 60 * 60 * 1000;

        await upsertArticles(
            [{ id: 'fresh-art', title: 'Fresh', pubDate: new Date(oneDayAgo).toISOString(), isDateUnknown: false }],
            { now: oneDayAgo, pruneStale: false }
        );

        // Summary cache: 1 fresh linked to fresh-art, 1 old (>3d), 1 orphaned (article deleted)
        await saveSummaryToDb({
            cacheKey: 'fresh-art::h1',
            articleId: 'fresh-art',
            contentHash: 'h1',
            summary: 'Fresh summary',
            now: oneDayAgo,
        });
        await saveSummaryToDb({
            cacheKey: 'old-art::h2',
            articleId: 'fresh-art',
            contentHash: 'h2',
            summary: 'Old summary',
            now: fourDaysAgo,
        });
        await saveSummaryToDb({
            cacheKey: 'deleted-art::h3',
            articleId: 'deleted-art',
            contentHash: 'h3',
            summary: 'Orphaned summary',
            now: oneDayAgo,
        });

        // Image cache: 1 fresh, 1 expired (>3d old) inserted directly so write-time eviction doesn't pre-delete it
        await setImageCacheEntryInDb('https://example.com/fresh-art', 'https://cdn.example.com/fresh.jpg', { now });
        const db = await getDatabase();
        await db.execute(
            'INSERT INTO image_cache (url, value, expires_at, last_accessed) VALUES (?, ?, ?, ?)',
            ['https://example.com/old-art', 'https://cdn.example.com/old.jpg', fourDaysAgo + 24 * 60 * 60 * 1000, fourDaysAgo]
        );

        // Feed HTTP cache: 1 old (4d), 1 fresh
        await saveFeedHttpCache('https://example.com/old-rss.xml', '"etag-old"', null);
        await db.execute('UPDATE feed_http_cache SET updated_at = ? WHERE url = ?', [
            fourDaysAgo,
            'https://example.com/old-rss.xml',
        ]);
        await saveFeedHttpCache('https://example.com/fresh-rss.xml', '"etag-fresh"', null);

        // Article embeddings: 1 active (linked to fresh-art), 1 orphaned (linked to deleted-art)
        await upsertArticleEmbeddings([
            { articleId: 'fresh-art', modelId: 'm1', contentHash: 'h1', vector: [0.1, 0.2, 0.3] },
            { articleId: 'deleted-art', modelId: 'm1', contentHash: 'h2', vector: [0.4, 0.5, 0.6] },
        ]);

        // AI cache: 1 expired, 1 active
        await db.execute(
            'INSERT INTO ai_cache (cache_key, feature, provider, payload_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
            ['ai-expired', 'qa', 'local', '{}', fourDaysAgo, oneDayAgo]
        );
        await db.execute(
            'INSERT INTO ai_cache (cache_key, feature, provider, payload_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
            ['ai-active', 'qa', 'local', '{}', now, now + 24 * 60 * 60 * 1000]
        );

        const result = await pruneExpiredCaches({ now, retentionDays: DEFAULT_RETENTION_DAYS });

        expect(result.summariesDeleted).toBe(2);
        expect(await countSummaryCacheEntries()).toBe(1);
        expect(await getSummaryFromDb('fresh-art::h1', { now })).toBe('Fresh summary');

        expect(result.imagesDeleted).toBe(1);
        expect(await countImageCacheEntries()).toBe(1);

        expect(result.feedHttpDeleted).toBe(1);
        expect(await getFeedHttpCache('https://example.com/old-rss.xml')).toBeNull();
        expect(await getFeedHttpCache('https://example.com/fresh-rss.xml')).not.toBeNull();

        expect(result.embeddingsDeleted).toBe(1);
        expect(await countArticleEmbeddings()).toBe(1);

        expect(result.aiCacheDeleted).toBe(1);
        const remainingAiRows = await db.select<{ cache_key: string }>(
            'SELECT cache_key FROM ai_cache ORDER BY cache_key ASC'
        );
        expect(remainingAiRows.map((r) => r.cache_key)).toEqual(['ai-active']);
        expect(await getAiCacheEntry('ai-expired')).toBeNull();
    });

    it('maybeVacuumDatabase respects cooldown and runs when forced', async () => {
        const now = new Date('2026-11-30T12:00:00Z').getTime();

        const ran = await maybeVacuumDatabase({ now, force: true });
        expect(ran).toBe(true);
        expect(await getPreference(PREFERENCE_KEYS.LAST_DB_VACUUM_AT)).toBe(now);

        // Immediately afterwards within cooldown, vacuum should skip even with loose thresholds
        const skipped = await maybeVacuumDatabase({
            now: now + 60_000,
            minFreelistPages: 0,
            minFreelistRatio: 0,
            cooldownMs: 24 * 60 * 60 * 1000,
        });
        expect(skipped).toBe(false);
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
