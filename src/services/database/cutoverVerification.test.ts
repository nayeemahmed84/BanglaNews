import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import initSqlJs from 'sql.js';
import {
    configureDatabase,
    closeDatabase,
    resetDatabaseForTests,
    getDatabase,
    getDatabaseHealth,
    LATEST_SCHEMA_VERSION,
} from './index.js';
import {
    runLegacyStorageCutover,
    LEGACY_LOCAL_STORAGE_KEYS,
} from './legacyCutover.js';
import {
    LEGACY_OFFLINE_DB_NAME,
    LEGACY_OFFLINE_STORE_NAME,
} from './legacyOfflineMigration.js';
import {
    PREFERENCE_KEYS,
    getPreference,
    setPreference,
    getSettings,
} from './repositories/preferencesRepository.js';
import { getBookmarks } from './repositories/bookmarksRepository.js';
import { getFollowedTopics } from './repositories/followedTopicsRepository.js';
import { getReadingHistory } from './repositories/readingHistoryRepository.js';
import {
    upsertArticles,
    getFreshCachedArticles,
    clearNewsCache,
    countCachedArticles,
} from './repositories/articlesRepository.js';
import {
    setImageCacheEntryInDb,
    clearImageCacheInDb,
    countImageCacheEntries,
} from './repositories/imageCacheRepository.js';
import {
    saveSummaryToDb,
    clearSummaryCacheInDb,
    countSummaryCacheEntries,
} from './repositories/summaryCacheRepository.js';
import { getOfflineArticles } from '../offlineStorage.js';
import { createBackupPayload, restoreBackupAtomically } from '../backupService.js';

import type { SqlRow, SqlValue, TauriRawDatabase } from './types.js';

const DEFAULTS = {
    sources: [{ id: 's1', name: 'Source 1', url: 'https://example.com/rss' }],
    enabledSources: ['s1'],
    theme: 'light',
    fontSize: 16,
};

async function seedLegacyOfflineDb(fakeIdb: IDBFactory, articles: Record<string, unknown>[]): Promise<void> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = fakeIdb.open(LEGACY_OFFLINE_DB_NAME, 1);
        req.onupgradeneeded = (e: IDBVersionChangeEvent) => {
            const d = (e.target as IDBOpenDBRequest).result;
            if (!d.objectStoreNames.contains(LEGACY_OFFLINE_STORE_NAME)) {
                d.createObjectStore(LEGACY_OFFLINE_STORE_NAME, { keyPath: 'id' });
            }
        };
        req.onsuccess = (e: Event) => resolve((e.target as IDBOpenDBRequest).result);
        req.onerror = (e: Event) => reject((e.target as IDBOpenDBRequest).error);
    });

    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([LEGACY_OFFLINE_STORE_NAME], 'readwrite');
        const store = tx.objectStore(LEGACY_OFFLINE_STORE_NAME);
        for (const a of articles) store.put(a);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
    db.close();
}

async function createMockTauriRawDb(): Promise<TauriRawDatabase> {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    const toPositional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');
    return {
        async execute(sql: string, params: SqlValue[] = []) {
            const converted = toPositional(sql);
            if (params && params.length > 0) raw.run(converted, params);
            else raw.run(converted);
            return { rowsAffected: raw.getRowsModified(), lastInsertId: 0 };
        },
        async select(sql: string, params: SqlValue[] = []) {
            const converted = toPositional(sql);
            const stmt = raw.prepare(converted);
            try {
                if (params && params.length > 0) stmt.bind(params);
                const rows: SqlRow[] = [];
                while (stmt.step()) rows.push(stmt.getAsObject());
                return rows;
            } finally {
                stmt.free();
            }
        },
        async close() {
            raw.close();
            return true;
        },
    };
}

describe('Storage cutover and verification matrix (Action 8)', () => {
    let fakeIdb: IDBFactory;
    const dbName = 'BanglaNews_Test_Cutover';

    const configureBrowser = () => {
        configureDatabase({
            forceBackend: 'sql.js',
            sqlJsOptions: {
                idbName: dbName,
                indexedDBFactory: fakeIdb,
            },
        });
    };

    beforeEach(async () => {
        localStorage.clear();
        await resetDatabaseForTests();
        fakeIdb = new IDBFactory();
        configureBrowser();
    });

    afterEach(async () => {
        await resetDatabaseForTests();
    });

    it('Fresh install: both browser and mocked Tauri reach latest schema cleanly', async () => {
        const browserHealth = await getDatabaseHealth();
        expect(browserHealth.ready).toBe(true);
        expect(browserHealth.backend).toBe('sql.js');
        expect(browserHealth.schemaVersion).toBe(LATEST_SCHEMA_VERSION);

        await resetDatabaseForTests();
        configureDatabase({
            forceBackend: 'tauri-sql',
            tauriOptions: {
                loadDatabase: async () => createMockTauriRawDb(),
            },
        });
        const tauriHealth = await getDatabaseHealth();
        expect(tauriHealth.ready).toBe(true);
        expect(tauriHealth.backend).toBe('tauri-sql');
        expect(tauriHealth.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    });

    it('Upgrade: migrates all legacy localStorage + IndexedDB records, cleans up legacy storage, and preserves unrelated keys', async () => {
        localStorage.setItem('unrelated_third_party_key', 'keep-me');
        localStorage.setItem('app_settings', JSON.stringify({ ...DEFAULTS, theme: 'dark' }));
        localStorage.setItem('theme', 'dark');
        localStorage.setItem('view_mode', 'list');
        localStorage.setItem('news_font_size', '20');
        localStorage.setItem('weather_location_consent', 'granted');
        localStorage.setItem('last_visit_time', '1700000000000');
        localStorage.setItem('bookmarked_news_ids', JSON.stringify(['bm-1', 'bm-2']));
        localStorage.setItem('followed_topics', JSON.stringify(['ক্রিকেট']));
        localStorage.setItem(
            'reading_history_v1',
            JSON.stringify({
                version: 1,
                records: {
                    'art-1': { id: 'art-1', readAt: '2026-11-29T00:00:00Z', dateKey: '2026-11-29', category: 'Sports', source: 'S1', sourceId: 's1' },
                },
            })
        );
        localStorage.setItem('news_cache', JSON.stringify([{ id: 'old-cache' }]));
        localStorage.setItem('bangla_news_image_cache', JSON.stringify({ version: 2, entries: {} }));

        await seedLegacyOfflineDb(fakeIdb, [
            { id: 'off-1', title: 'অফলাইন খবর', content: 'বিস্তারিত', savedAt: 1700000000100 },
        ]);

        const res = await runLegacyStorageCutover({
            indexedDBFactory: fakeIdb,
            defaultSettings: DEFAULTS,
        });
        expect(res.alreadyCompleted).toBe(false);
        expect(res.migrated).toBe(true);
        expect(res.corruptedKeys).toEqual([]);
        expect(res.importedOfflineCount).toBe(1);

        // All legacy keys removed; unrelated key preserved
        for (const key of LEGACY_LOCAL_STORAGE_KEYS) {
            expect(localStorage.getItem(key)).toBeNull();
        }
        expect(localStorage.getItem('unrelated_third_party_key')).toBe('keep-me');

        // Legacy BanglaNews_Offline IndexedDB deleted
        const dbs = await fakeIdb.databases();
        expect(dbs.some((d) => d.name === LEGACY_OFFLINE_DB_NAME)).toBe(false);

        // Restart (close & reopen SQLite) and verify all records exist exactly once
        await closeDatabase();
        configureBrowser();

        const second = await runLegacyStorageCutover({
            indexedDBFactory: fakeIdb,
            defaultSettings: DEFAULTS,
        });
        expect(second.alreadyCompleted).toBe(true);

        expect((await getSettings(DEFAULTS)).theme).toBe('dark');
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('list');
        expect(await getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE)).toBe(20);
        expect(await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT)).toBe('granted');
        expect(await getBookmarks()).toEqual(['bm-1', 'bm-2']);
        expect(await getFollowedTopics()).toEqual(['ক্রিকেট']);
        expect(Object.keys((await getReadingHistory()).records)).toEqual(['art-1']);
        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['off-1']);
    });

    it('Retry: retains legacy storage on partial failure and completes without duplicating or overwriting newer SQLite values', async () => {
        localStorage.setItem('view_mode', 'list');
        localStorage.setItem('bookmarked_news_ids', JSON.stringify(['bm-1']));
        await seedLegacyOfflineDb(fakeIdb, [
            { id: 'off-retry', title: 'Retry Article', content: 'Body', savedAt: 1700000000500 },
        ]);

        // Force offline importer to fail on first attempt by passing a broken indexedDBFactory
        const brokenIdb = {
            open: () => {
                throw new Error('simulated idb open failure');
            },
        };

        await expect(
            runLegacyStorageCutover({
                indexedDBFactory: brokenIdb,
                defaultSettings: DEFAULTS,
            })
        ).rejects.toThrow('simulated idb open failure');

        // Legacy localStorage keys must NOT have been deleted yet
        expect(localStorage.getItem('view_mode')).toBe('list');
        expect(localStorage.getItem('bookmarked_news_ids')).not.toBeNull();

        // User updates view_mode in SQLite before retry
        await setPreference(PREFERENCE_KEYS.VIEW_MODE, 'grid');

        // Retry with working indexedDBFactory
        const retryRes = await runLegacyStorageCutover({
            indexedDBFactory: fakeIdb,
            defaultSettings: DEFAULTS,
        });
        expect(retryRes.alreadyCompleted).toBe(false);
        expect(retryRes.importedOfflineCount).toBe(1);

        // Newer SQLite value was NOT overwritten; offline article imported; legacy keys now cleaned
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('grid');
        expect(await getBookmarks()).toEqual(['bm-1']);
        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['off-retry']);
        expect(localStorage.getItem('view_mode')).toBeNull();
    });

    it('Corrupt legacy values: preserves corrupt keys, reports them, and allows app to start with defaults', async () => {
        localStorage.setItem('app_settings', '{corrupt-json');
        localStorage.setItem('reading_history_v1', '{bad-history');
        localStorage.setItem('bookmarked_news_ids', JSON.stringify(['valid-bm']));

        const res = await runLegacyStorageCutover({
            indexedDBFactory: fakeIdb,
            defaultSettings: DEFAULTS,
        });

        expect(res.historyCorrupted).toBe(true);
        expect(res.corruptedKeys).toContain('app_settings');
        expect(res.corruptedKeys).toContain('reading_history_v1');

        // Corrupt keys preserved in localStorage for recovery; valid key migrated & cleaned up
        expect(localStorage.getItem('app_settings')).toBe('{corrupt-json');
        expect(localStorage.getItem('reading_history_v1')).toBe('{bad-history');
        expect(localStorage.getItem('bookmarked_news_ids')).toBeNull();

        // App starts cleanly with defaults for corrupt fields and migrated valid bookmarks
        expect(await getSettings(DEFAULTS)).toEqual(DEFAULTS);
        expect(await getBookmarks()).toEqual(['valid-bm']);
    });

    it('Offline, Isolation, and Backup round-trip after cutover', async () => {
        const now = Date.now();
        await upsertArticles(
            [{ id: 'cached-1', title: 'Cached Story', pubDate: new Date(now - 1000).toISOString(), cachedAt: now }],
            { now, pruneStale: false }
        );
        await setImageCacheEntryInDb('https://example.com/1', 'https://cdn.example.com/1.jpg', { now });
        await saveSummaryToDb({ cacheKey: 'k1', articleId: 'cached-1', contentHash: 'h1', summary: 'Summary 1', now });

        // Restore a v2 backup with user data + offline article
        const restoreRes = await restoreBackupAtomically({
            version: 2,
            data: {
                settings: { ...DEFAULTS, theme: 'dark' },
                bookmarks: ['cached-1'],
                followedTopics: ['বাংলাদেশ'],
                viewMode: 'list',
                articleFontSize: 18,
                offlineArticles: [{ id: 'off-save', title: 'Saved Offline', content: 'Offline text', savedAt: now }],
            },
        });
        expect(restoreRes.ok).toBe(true);

        // Simulate offline restart (close & reopen)
        await closeDatabase();
        configureBrowser();

        expect((await getFreshCachedArticles({ now })).map((a) => a.id)).toEqual(['cached-1']);
        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['off-save']);

        // Isolation: clear each cache individually and verify user data remains intact
        await clearNewsCache();
        expect(await countCachedArticles()).toBe(0);
        expect(await countImageCacheEntries()).toBe(1);
        expect(await countSummaryCacheEntries()).toBe(1);

        await clearImageCacheInDb();
        expect(await countImageCacheEntries()).toBe(0);
        expect(await countSummaryCacheEntries()).toBe(1);

        await clearSummaryCacheInDb();
        expect(await countSummaryCacheEntries()).toBe(0);

        // User-owned data & offline articles remain untouched
        expect((await getSettings(DEFAULTS)).theme).toBe('dark');
        expect(await getBookmarks()).toEqual(['cached-1']);
        expect(await getFollowedTopics()).toEqual(['বাংলাদেশ']);
        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['off-save']);

        // Backup export round-trip works cleanly after cutover
        const exported = await createBackupPayload();
        expect(exported.payload.data.bookmarks).toEqual(['cached-1']);
        expect(exported.payload.data.offlineArticles).toHaveLength(1);
        expect(exported.payload.notes.cachesExcluded).toBe(true);

        // Ensure getDatabase() is healthy
        const db = await getDatabase();
        expect(db.backend).toBe('sql.js');
    });
});
