import { getDatabase } from './index.js';
import { PREFERENCE_KEYS } from './repositories/preferencesRepository.js';
import { LEGACY_THEME_KEY, APP_SETTINGS_KEY, normalizeSettings } from '../../utils/themeUtils.js';
import { parseLegacyReadingHistory } from '../readingHistory.js';
import type { StorageLike } from './types.js';
import type { ReadingHistoryRecord } from '../../types/index.js';

interface PreferenceValueRow {
    value_json: string;
    [key: string]: unknown;
}

interface LegacyUserDataMarker {
    completedAt?: number;
    historyCorrupted?: boolean;
    corruptedKeys?: string[];
    hadStorage?: boolean;
}

export interface MigrateLegacyUserDataOptions {
    storage?: StorageLike | null;
    defaultSettings?: Record<string, unknown> | null;
}

export interface MigrateLegacyUserDataResult {
    migrated: boolean;
    alreadyCompleted: boolean;
    historyCorrupted: boolean;
    corruptedKeys: string[];
}

function safeReadJson(
    storage: StorageLike,
    key: string
): { exists: boolean; ok: boolean; value: unknown } {
    try {
        const raw = storage.getItem(key);
        if (raw === null || raw === undefined) return { exists: false, ok: true, value: null };
        return { exists: true, ok: true, value: JSON.parse(raw) as unknown };
    } catch {
        return { exists: true, ok: false, value: null };
    }
}

/**
 * Migrates legacy localStorage preferences, bookmarks, followed topics, and reading history
 * into SQLite exactly once inside a single transaction.
 *
 * - Marks completion in `preferences` only inside the committed transaction.
 * - Never overwrites newer SQLite values on subsequent startups.
 * - Leaves legacy localStorage keys intact until Action 8 verifies the cutover.
 */
export async function migrateLegacyUserDataOnce({
    storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : null,
    defaultSettings = null,
}: MigrateLegacyUserDataOptions = {}): Promise<MigrateLegacyUserDataResult> {
    const db = await getDatabase();

    // Check migration marker first
    const markerRows = await db.select<PreferenceValueRow>(
        'SELECT value_json FROM preferences WHERE key = ?',
        [PREFERENCE_KEYS.LEGACY_USER_DATA_MIGRATED]
    );
    if (markerRows.length > 0) {
        let marker: LegacyUserDataMarker = {};
        try {
            marker = JSON.parse(markerRows[0].value_json) as LegacyUserDataMarker;
        } catch {
            marker = {};
        }
        return {
            migrated: false,
            alreadyCompleted: true,
            historyCorrupted: Boolean(marker?.historyCorrupted),
            corruptedKeys: Array.isArray(marker?.corruptedKeys) ? marker.corruptedKeys : [],
        };
    }

    if (!storage) {
        // Still mark migration complete so we don't re-check on every run
        await db.execute(
            `INSERT INTO preferences (key, value_json, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(key) DO NOTHING`,
            [
                PREFERENCE_KEYS.LEGACY_USER_DATA_MIGRATED,
                JSON.stringify({ completedAt: Date.now(), historyCorrupted: false, corruptedKeys: [], hadStorage: false }),
                Date.now(),
            ]
        );
        return { migrated: false, alreadyCompleted: false, historyCorrupted: false, corruptedKeys: [] };
    }

    // Parse all legacy localStorage values before opening the write transaction
    const corruptedKeys: string[] = [];

    const rawSettings = safeReadJson(storage, APP_SETTINGS_KEY);
    if (rawSettings.exists && (!rawSettings.ok || !rawSettings.value || typeof rawSettings.value !== 'object' || Array.isArray(rawSettings.value))) {
        corruptedKeys.push(APP_SETTINGS_KEY);
    }
    const legacyTheme = storage.getItem(LEGACY_THEME_KEY);
    const hasSettingsToImport =
        (rawSettings.exists && rawSettings.ok && rawSettings.value && typeof rawSettings.value === 'object' && !Array.isArray(rawSettings.value)) ||
        legacyTheme === 'light' ||
        legacyTheme === 'dark';

    const settingsToImport = hasSettingsToImport
        ? normalizeSettings(
              rawSettings.ok ? rawSettings.value : null,
              defaultSettings || { sources: [], enabledSources: [], theme: 'light' },
              legacyTheme
          )
        : null;

    const rawViewMode = storage.getItem('view_mode');
    const viewModeToImport = rawViewMode === 'grid' || rawViewMode === 'list' ? rawViewMode : null;

    const rawFontSize = storage.getItem('news_font_size');
    const parsedFontSize = rawFontSize !== null ? parseInt(rawFontSize, 10) : NaN;
    const fontSizeToImport =
        Number.isFinite(parsedFontSize) && parsedFontSize >= 10 && parsedFontSize <= 36
            ? parsedFontSize
            : null;

    const rawWeatherConsent = storage.getItem('weather_location_consent');
    const weatherConsentToImport =
        rawWeatherConsent === 'granted' || rawWeatherConsent === 'default'
            ? rawWeatherConsent
            : null;

    const rawLastVisit = storage.getItem('last_visit_time');
    const parsedLastVisit = rawLastVisit !== null ? parseInt(rawLastVisit, 10) : NaN;
    const lastVisitToImport =
        Number.isFinite(parsedLastVisit) && parsedLastVisit > 0 ? parsedLastVisit : null;

    const rawBookmarks = safeReadJson(storage, 'bookmarked_news_ids');
    if (rawBookmarks.exists && (!rawBookmarks.ok || !Array.isArray(rawBookmarks.value))) {
        corruptedKeys.push('bookmarked_news_ids');
    }
    const bookmarksToImport: string[] =
        rawBookmarks.ok && Array.isArray(rawBookmarks.value)
            ? rawBookmarks.value.filter((id): id is string => typeof id === 'string' && id.length > 0)
            : [];

    const rawTopics = safeReadJson(storage, 'followed_topics');
    if (rawTopics.exists && (!rawTopics.ok || !Array.isArray(rawTopics.value))) {
        corruptedKeys.push('followed_topics');
    }
    const topicsToImport: string[] =
        rawTopics.ok && Array.isArray(rawTopics.value)
            ? rawTopics.value.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean)
            : [];

    const legacyHistory = parseLegacyReadingHistory(storage as Storage);
    if (legacyHistory.corrupted) {
        if (storage.getItem('reading_history_v1') !== null) corruptedKeys.push('reading_history_v1');
        if (storage.getItem('read_news_ids') !== null) corruptedKeys.push('read_news_ids');
        if (storage.getItem('read_activity_log') !== null) corruptedKeys.push('read_activity_log');
    }
    const historyRecords: ReadingHistoryRecord[] = Object.values(
        (legacyHistory.history.records || {}) as Record<string, ReadingHistoryRecord>
    );

    const now = Date.now();

    await db.transaction(async (tx) => {
        // Re-check marker inside transaction for concurrency safety
        const check = await tx.select('SELECT key FROM preferences WHERE key = ?', [
            PREFERENCE_KEYS.LEGACY_USER_DATA_MIGRATED,
        ]);
        if (check.length > 0) {
            return;
        }

        const insertPrefIfAbsent = async (key: string, value: unknown): Promise<void> => {
            await tx.execute(
                `INSERT INTO preferences (key, value_json, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(key) DO NOTHING`,
                [key, JSON.stringify(value), now]
            );
        };

        if (settingsToImport !== null) {
            await insertPrefIfAbsent(PREFERENCE_KEYS.APP_SETTINGS, settingsToImport);
        }
        if (viewModeToImport !== null) {
            await insertPrefIfAbsent(PREFERENCE_KEYS.VIEW_MODE, viewModeToImport);
        }
        if (fontSizeToImport !== null) {
            await insertPrefIfAbsent(PREFERENCE_KEYS.NEWS_FONT_SIZE, fontSizeToImport);
        }
        if (weatherConsentToImport !== null) {
            await insertPrefIfAbsent(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT, weatherConsentToImport);
        }
        if (lastVisitToImport !== null) {
            await insertPrefIfAbsent(PREFERENCE_KEYS.LAST_VISIT_TIME, lastVisitToImport);
        }

        let bookmarkIdx = 0;
        for (const id of bookmarksToImport) {
            await tx.execute(
                'INSERT OR IGNORE INTO bookmarks (article_id, created_at) VALUES (?, ?)',
                [id, now + bookmarkIdx]
            );
            bookmarkIdx += 1;
        }

        let topicIdx = 0;
        for (const topic of topicsToImport) {
            await tx.execute(
                'INSERT OR IGNORE INTO followed_topics (topic, created_at) VALUES (?, ?)',
                [topic, now + topicIdx]
            );
            topicIdx += 1;
        }

        for (const rec of historyRecords) {
            await tx.execute(
                `INSERT OR IGNORE INTO reading_history
                 (article_id, read_at, date_key, category, source, source_id)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    rec.id,
                    rec.readAt ?? null,
                    rec.dateKey ?? null,
                    rec.category ?? null,
                    rec.source ?? null,
                    rec.sourceId ?? null,
                ]
            );
        }

        // Mark migration complete ONLY as the final statement of the transaction
        await tx.execute(
            `INSERT INTO preferences (key, value_json, updated_at)
             VALUES (?, ?, ?)`,
            [
                PREFERENCE_KEYS.LEGACY_USER_DATA_MIGRATED,
                JSON.stringify({
                    completedAt: now,
                    historyCorrupted: legacyHistory.corrupted,
                    corruptedKeys,
                }),
                now,
            ]
        );
    });

    return {
        migrated: true,
        alreadyCompleted: false,
        historyCorrupted: legacyHistory.corrupted,
        corruptedKeys,
    };
}
