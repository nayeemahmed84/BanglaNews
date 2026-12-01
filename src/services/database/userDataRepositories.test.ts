import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { configureDatabase, closeDatabase, resetDatabaseForTests, getDatabase } from './index.js';
import { migrateLegacyUserDataOnce } from './legacyUserDataMigration.js';
import {
    PREFERENCE_KEYS,
    getPreference,
    setPreference,
    getSettings,
    saveSettings,
} from './repositories/preferencesRepository.js';
import {
    getBookmarks,
    toggleBookmark,
    replaceBookmarks,
} from './repositories/bookmarksRepository.js';
import {
    getFollowedTopics,
    addFollowedTopic,
    removeFollowedTopic,
} from './repositories/followedTopicsRepository.js';
import {
    getReadingHistory,
    recordArticleReadInDb,
} from './repositories/readingHistoryRepository.js';
import { READING_HISTORY_KEY } from '../readingHistory.js';

const DEFAULTS = {
    sources: [{ id: 's1', name: 'Source 1', url: 'https://example.com/rss' }],
    enabledSources: ['s1'],
    theme: 'light',
    fontSize: 16,
};

describe('User data & settings SQLite repositories (Action 3)', () => {
    let fakeIdb: IDBFactory;
    const dbName = 'BanglaNews_Test_UserData';

    const configureForDb = () => {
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
        configureForDb();
    });

    afterEach(async () => {
        await resetDatabaseForTests();
    });

    it('persists settings, preferences, bookmarks, topics, and history across DB close/reopen', async () => {
        await saveSettings({ ...DEFAULTS, theme: 'dark', fontSize: 18 });
        await setPreference(PREFERENCE_KEYS.VIEW_MODE, 'list');
        await setPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE, 20);
        await setPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT, 'granted');
        await setPreference(PREFERENCE_KEYS.LAST_VISIT_TIME, 1700000000000);

        await replaceBookmarks(['b-1', 'b-2', 'b-3']);
        await addFollowedTopic('ক্রিকেট');
        await addFollowedTopic('প্রযুক্তি');
        await recordArticleReadInDb(
            { id: 'art-1', category: 'Sports', source: 'প্রথম আলো', sourceId: 'pa' },
            new Date('2026-11-30T12:00:00Z')
        );

        // Simulate full reload by closing and reopening against the same IndexedDB
        await closeDatabase();
        configureForDb();

        expect((await getSettings(DEFAULTS)).theme).toBe('dark');
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('list');
        expect(await getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE)).toBe(20);
        expect(await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT)).toBe('granted');
        expect(await getPreference(PREFERENCE_KEYS.LAST_VISIT_TIME)).toBe(1700000000000);
        expect(await getBookmarks()).toEqual(['b-1', 'b-2', 'b-3']);
        expect(await getFollowedTopics()).toEqual(['ক্রিকেট', 'প্রযুক্তি']);

        const history = await getReadingHistory();
        expect(Object.keys(history.records)).toEqual(['art-1']);
        expect(history.records['art-1'].category).toBe('Sports');

        // Toggle & remove operations
        const toggled = await toggleBookmark('b-2');
        expect(toggled.bookmarked).toBe(false);
        expect(toggled.bookmarks).toEqual(['b-1', 'b-3']);

        const remainingTopics = await removeFollowedTopic('ক্রিকেট');
        expect(remainingTopics).toEqual(['প্রযুক্তি']);
    });

    it('migrates legacy localStorage values once, leaves legacy keys intact, and never overwrites newer SQLite values', async () => {
        localStorage.setItem('app_settings', JSON.stringify({ ...DEFAULTS, theme: 'dark' }));
        localStorage.setItem('view_mode', 'list');
        localStorage.setItem('news_font_size', '22');
        localStorage.setItem('weather_location_consent', 'granted');
        localStorage.setItem('last_visit_time', '1700000000123');
        localStorage.setItem('bookmarked_news_ids', JSON.stringify(['bm-1', 'bm-2']));
        localStorage.setItem('followed_topics', JSON.stringify(['অর্থনীতি', 'বিজ্ঞান']));
        localStorage.setItem(
            READING_HISTORY_KEY,
            JSON.stringify({
                version: 1,
                records: {
                    'r-1': { id: 'r-1', readAt: '2026-11-29T00:00:00Z', dateKey: '2026-11-29', category: 'Tech', source: 'BBC', sourceId: 'bbc' },
                },
            })
        );

        const first = await migrateLegacyUserDataOnce({ defaultSettings: DEFAULTS });
        expect(first.migrated).toBe(true);
        expect(first.alreadyCompleted).toBe(false);
        expect(first.historyCorrupted).toBe(false);

        // Legacy keys are left intact until Action 8
        expect(localStorage.getItem('view_mode')).toBe('list');
        expect(localStorage.getItem('bookmarked_news_ids')).not.toBeNull();

        // Values are now in SQLite
        expect((await getSettings(DEFAULTS)).theme).toBe('dark');
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('list');
        expect(await getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE)).toBe(22);
        expect(await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT)).toBe('granted');
        expect(await getPreference(PREFERENCE_KEYS.LAST_VISIT_TIME)).toBe(1700000000123);
        expect(await getBookmarks()).toEqual(['bm-1', 'bm-2']);
        expect(await getFollowedTopics()).toEqual(['অর্থনীতি', 'বিজ্ঞান']);
        expect(Object.keys((await getReadingHistory()).records)).toEqual(['r-1']);

        // Update SQLite values
        await setPreference(PREFERENCE_KEYS.VIEW_MODE, 'grid');
        await toggleBookmark('bm-1');

        // Re-running migration on subsequent startup does NOT overwrite newer SQLite values or duplicate records
        const second = await migrateLegacyUserDataOnce({ defaultSettings: DEFAULTS });
        expect(second.migrated).toBe(false);
        expect(second.alreadyCompleted).toBe(true);
        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('grid');
        expect(await getBookmarks()).toEqual(['bm-2']);
    });

    it('preserves prior persisted data when a DB write fails', async () => {
        await setPreference(PREFERENCE_KEYS.VIEW_MODE, 'grid');
        const db = await getDatabase();
        const origExecute = db.execute;
        db.execute = async () => {
            throw new Error('simulated disk full');
        };

        try {
            await expect(setPreference(PREFERENCE_KEYS.VIEW_MODE, 'list')).rejects.toThrow('simulated disk full');
        } finally {
            db.execute = origExecute;
        }

        expect(await getPreference(PREFERENCE_KEYS.VIEW_MODE)).toBe('grid');
    });
});
