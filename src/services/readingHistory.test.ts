import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    loadReadingHistoryAsync,
    recordArticleReadAsync,
    clearReadingHistoryAsync,
    computeReadingStats,
    READING_HISTORY_KEY,
    LEGACY_READ_IDS_KEY,
    LEGACY_ACTIVITY_LOG_KEY,
} from './readingHistory.js';
import { setupTestDatabase, teardownTestDatabase } from './database/testHelpers.js';
import { migrateLegacyUserDataOnce } from './database/legacyUserDataMigration.js';

describe('readingHistory service (SQLite-backed)', () => {
    beforeEach(async () => {
        localStorage.clear();
        await setupTestDatabase();
    });

    afterEach(async () => {
        await teardownTestDatabase();
    });

    it('retains category and source stats in SQLite even after articles are removed from the feed', async () => {
        let { history } = await loadReadingHistoryAsync();
        history = await recordArticleReadAsync(
            history,
            { id: 'a1', category: 'Sports', source: 'প্রথম আলো', sourceId: 'prothom-alo' },
            new Date('2026-11-28T10:00:00Z')
        );
        history = await recordArticleReadAsync(
            history,
            { id: 'a2', category: 'Sports', source: 'প্রথম আলো', sourceId: 'prothom-alo' },
            new Date('2026-11-29T10:00:00Z')
        );
        await recordArticleReadAsync(
            history,
            { id: 'a3', category: 'Technology', source: 'বিবিসি বাংলা', sourceId: 'bbc-bangla' },
            new Date('2026-11-30T10:00:00Z')
        );

        // Reload fresh from SQLite (no feed array passed at all)
        const reloaded = await loadReadingHistoryAsync();
        expect(reloaded.corrupted).toBe(false);

        const stats = computeReadingStats(reloaded.history);
        expect(stats.totalRead).toBe(3);
        expect(stats.favoriteSource).toEqual({ name: 'প্রথম আলো', count: 2 });
        expect(stats.categoryData).toEqual([
            { name: 'Sports', value: 2 },
            { name: 'Technology', value: 1 },
        ]);
        expect(stats.activityLog['2026-11-28']).toEqual(['a1']);
        expect(stats.activityLog['2026-11-29']).toEqual(['a2']);
        expect(stats.activityLog['2026-11-30']).toEqual(['a3']);
    });

    it('migrates legacy ID-only localStorage history into SQLite once and preserves total count', async () => {
        localStorage.setItem(LEGACY_READ_IDS_KEY, JSON.stringify(['old-1', 'old-2', 'old-3']));
        localStorage.setItem(LEGACY_ACTIVITY_LOG_KEY, JSON.stringify({ '2026-11-20': ['old-1', 'old-2'] }));

        const migration = await migrateLegacyUserDataOnce();
        expect(migration.migrated).toBe(true);
        expect(migration.historyCorrupted).toBe(false);

        const { history } = await loadReadingHistoryAsync();
        const stats = computeReadingStats(history);
        expect(stats.totalRead).toBe(3);
        expect(stats.activityLog['2026-11-20']).toEqual(['old-1', 'old-2']);

        // Repeated startup does not duplicate or re-migrate
        const second = await migrateLegacyUserDataOnce();
        expect(second.alreadyCompleted).toBe(true);
        expect(second.migrated).toBe(false);
    });

    it('clears reading history completely from SQLite', async () => {
        const { history } = await loadReadingHistoryAsync();
        await recordArticleReadAsync(history, { id: 'a1', category: 'World', source: 'এনটিভি' });

        const cleared = await clearReadingHistoryAsync();
        expect(computeReadingStats(cleared).totalRead).toBe(0);

        const reloaded = await loadReadingHistoryAsync();
        expect(computeReadingStats(reloaded.history).totalRead).toBe(0);
    });

    it('handles corrupt legacy localStorage history without throwing and flags corruption on migration', async () => {
        localStorage.setItem(READING_HISTORY_KEY, '{bad-json');
        const migration = await migrateLegacyUserDataOnce();
        expect(migration.historyCorrupted).toBe(true);

        const { history } = await loadReadingHistoryAsync();
        expect(computeReadingStats(history).totalRead).toBe(0);
    });
});
