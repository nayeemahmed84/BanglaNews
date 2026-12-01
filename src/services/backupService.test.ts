import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    createBackupPayload,
    validateAndNormalizeBackup,
    restoreBackupAtomically,
    BACKUP_SCHEMA_VERSION,
} from './backupService.js';
import type { AppSettings } from '../types';
import { setupTestDatabase, teardownTestDatabase } from './database/testHelpers.js';
import { getDatabase } from './database/index.js';
import {
    PREFERENCE_KEYS,
    getPreference,
    setPreference,
    saveSettings,
    getSettings,
} from './database/repositories/preferencesRepository.js';
import { replaceBookmarks, getBookmarks } from './database/repositories/bookmarksRepository.js';
import { replaceFollowedTopics, getFollowedTopics } from './database/repositories/followedTopicsRepository.js';
import { replaceReadingHistoryInDb, getReadingHistory } from './database/repositories/readingHistoryRepository.js';
import { saveOfflineArticleInDb, getOfflineArticlesFromDb } from './database/repositories/offlineArticlesRepository.js';
import { upsertArticles } from './database/repositories/articlesRepository.js';
import { setImageCacheEntryInDb } from './database/repositories/imageCacheRepository.js';
import { saveSummaryToDb } from './database/repositories/summaryCacheRepository.js';

describe('backupService SQLite validation, migration, and transactional restore (Action 7)', () => {
    beforeEach(async () => {
        await setupTestDatabase();
    });

    afterEach(async () => {
        await teardownTestDatabase();
    });

    it('round-trips all documented v2 fields (including Unicode/Bengali & large offline articles) while excluding caches', async () => {
        const initialSettings = {
            sources: [{ id: 's1', name: 'প্রথম আলো', url: 'https://example.com/rss' }],
            enabledSources: ['s1'],
            theme: 'dark',
            fontSize: 18,
            viewDensity: 'compact',
            itemsPerPage: 25,
            refreshInterval: 300000,
        };
        const history = {
            version: 1,
            records: {
                'art-1': {
                    id: 'art-1',
                    readAt: '2026-11-29T00:00:00Z',
                    dateKey: '2026-11-29',
                    category: 'Sports',
                    source: 'প্রথম আলো',
                    sourceId: 's1',
                },
            },
        };
        const largeBody = 'বাংলাদেশে প্রযুক্তির উন্নয়ন দ্রুত গতিতে এগিয়ে চলেছে। '.repeat(200);
        const offlineArticle = {
            id: 'off-1',
            title: 'অফলাইন সংবাদ শিরোনাম',
            content: largeBody,
            contentHtml: `<p>${largeBody}</p>`,
            image: 'https://cdn.example.com/img.jpg',
            savedAt: 1700000000000,
        };

        await saveSettings(initialSettings);
        await replaceReadingHistoryInDb(history);
        await replaceBookmarks(['art-1', 'art-2']);
        await replaceFollowedTopics(['ক্রিকেট', 'প্রযুক্তি']);
        await setPreference(PREFERENCE_KEYS.VIEW_MODE, 'list');
        await setPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE, 20);
        await saveOfflineArticleInDb(offlineArticle, { savedAt: offlineArticle.savedAt });

        // Populate rebuildable caches that MUST be excluded from backup
        await upsertArticles([{ id: 'cached-should-not-export', title: 'Transient Feed' }], { pruneStale: false });
        await setImageCacheEntryInDb('https://example.com/secret-cache', 'https://cdn.example.com/c.jpg');
        await saveSummaryToDb({
            cacheKey: 'sum-key-1',
            articleId: 'cached-should-not-export',
            contentHash: 'abc',
            summary: 'cached-summary-should-not-export',
        });

        const exported = await createBackupPayload();

        expect(exported.payload.version).toBe(BACKUP_SCHEMA_VERSION);
        expect(exported.payload.notes.cachesExcluded).toBe(true);
        expect(exported.payload.notes.remoteImagesRequireNetwork).toBe(true);
        expect(exported.serialized).not.toContain('cached-should-not-export');
        expect(exported.serialized).not.toContain('secret-cache');
        expect(exported.serialized).not.toContain('cached-summary-should-not-export');

        // Start a brand-new empty SQLite database and restore
        await setupTestDatabase();
        const result = await restoreBackupAtomically(exported.serialized);

        expect(result.ok).toBe(true);
        expect(await getSettings({})).toEqual(initialSettings);
        expect(await getReadingHistory()).toEqual(history);
        expect(await getBookmarks()).toEqual(['art-1', 'art-2']);
        expect(await getFollowedTopics()).toEqual(['ক্রিকেট', 'প্রযুক্তি']);
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('list');
        expect(await getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE)).toBe(20);
        expect(await getOfflineArticlesFromDb()).toEqual([offlineArticle]);
    });

    it('rejects unsupported versions and malformed shapes without modifying SQLite', async () => {
        await saveSettings({ theme: 'light', sources: [], enabledSources: [] });

        const unsupported = await restoreBackupAtomically({ version: 99, data: {} });
        expect(unsupported.ok).toBe(false);
        expect(unsupported.error).toContain('99');
        expect((await getSettings({} as AppSettings)).theme).toBe('light');

        const badSettings = await restoreBackupAtomically({
            version: 2,
            data: { settings: { theme: 'neon-pink' } },
        });
        expect(badSettings.ok).toBe(false);
        expect((await getSettings({} as AppSettings)).theme).toBe('light');

        const badOffline = validateAndNormalizeBackup({
            version: 2,
            data: { settings: {}, offlineArticles: [{ id: '', title: 123 }] },
        });
        expect(badOffline.ok).toBe(false);
    });

    it('migrates supported v1 and legacy settings-only backups into SQLite', async () => {
        const v1Backup = {
            version: 1,
            settings: { theme: 'dark', fontSize: 16 },
            readIds: ['r1', 'r2'],
            bookmarks: ['b1'],
            followedTopics: ['ঢাকা'],
        };

        const v1Result = await restoreBackupAtomically(v1Backup);
        expect(v1Result.ok).toBe(true);
        expect(v1Result.migratedFrom).toBe('v1');
        expect(Object.keys((await getReadingHistory()).records).sort()).toEqual(['r1', 'r2']);
        expect(await getBookmarks()).toEqual(['b1']);
        expect(await getFollowedTopics()).toEqual(['ঢাকা']);

        const legacySettings = {
            sources: [{ id: 's1', name: 'Test', homepage: 'https://test.example' }],
            enabledSources: ['s1'],
            theme: 'light',
        };
        const legacyResult = await restoreBackupAtomically(legacySettings);
        expect(legacyResult.ok).toBe(true);
        expect(legacyResult.migratedFrom).toBe('legacy-settings');
        expect(legacyResult.isLegacySettingsOnly).toBe(true);
        expect((await getSettings({} as AppSettings)).theme).toBe('light');
        // Legacy settings-only restore preserves existing bookmarks/topics
        expect(await getBookmarks()).toEqual(['b1']);
    });

    it('rolls back entire SQLite transaction when a SQL error happens midway through restore', async () => {
        await saveSettings({ theme: 'light', sources: [], enabledSources: [] });
        await setPreference(PREFERENCE_KEYS.VIEW_MODE, 'grid');
        await replaceBookmarks(['keep-bm']);

        const db = await getDatabase();
        const origTransaction = db.transaction;
        // Inject a failure midway through the transaction (after app_settings and bookmarks are written)
        db.transaction = ((fn: (tx: typeof db) => Promise<unknown>) =>
            origTransaction.call(db, async (tx) => {
                const wrappedTx = {
                    select: tx.select,
                    execute: async (sql: string, params?: Parameters<typeof tx.execute>[1]) => {
                        if (sql.includes('INSERT OR REPLACE INTO offline_articles')) {
                            throw new Error('simulated mid-restore SQL failure');
                        }
                        return tx.execute(sql, params);
                    },
                };
                return fn(wrappedTx as typeof db);
            })) as typeof db.transaction;

        try {
            const result = await restoreBackupAtomically({
                version: 2,
                data: {
                    settings: { theme: 'dark' },
                    viewMode: 'list',
                    bookmarks: ['new-bm'],
                    offlineArticles: [{ id: 'off-1', title: 'Will Fail' }],
                },
            });
            expect(result.ok).toBe(false);
            expect(result.error).toContain('simulated mid-restore SQL failure');
        } finally {
            db.transaction = origTransaction;
        }

        // Prior SQLite state must be 100% intact (no partial commit!)
        expect((await getSettings({} as AppSettings)).theme).toBe('light');
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('grid');
        expect(await getBookmarks()).toEqual(['keep-bm']);
        expect(await getOfflineArticlesFromDb()).toEqual([]);
    });

    it('rejects export explicitly on SQLite read failure instead of returning an empty backup', async () => {
        const db = await getDatabase();
        const origSelect = db.select;
        db.select = async () => {
            throw new Error('simulated read failure');
        };

        try {
            await expect(createBackupPayload()).rejects.toThrow('simulated read failure');
        } finally {
            db.select = origSelect;
        }
    });
});
