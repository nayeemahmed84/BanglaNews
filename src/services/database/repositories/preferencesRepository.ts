import { getDatabase } from '../index.js';
import { normalizeSettings, APP_SETTINGS_KEY } from '../../../utils/themeUtils.js';
import type { AppSettings } from '../../../types/index.js';

interface PreferenceValueRow {
    value_json: string;
    [key: string]: unknown;
}

interface PreferenceEntryRow {
    key: string;
    value_json: string;
    [key: string]: unknown;
}

export const PREFERENCE_KEYS = Object.freeze({
    APP_SETTINGS: APP_SETTINGS_KEY,
    VIEW_MODE: 'view_mode',
    NEWS_FONT_SIZE: 'news_font_size',
    PHOTO_CARD_PREFS: 'photo_card_prefs',
    SETTINGS_ACTIVE_TAB: 'settings_active_tab',
    WEATHER_LOCATION_CONSENT: 'weather_location_consent',
    LAST_VISIT_TIME: 'last_visit_time',
    LAST_DB_VACUUM_AT: 'last_db_vacuum_at',
    USER_INTEREST_PROFILE: 'user_interest_profile_v1',
    UNREAD_SORT_MODE: 'unread_sort_mode',
    LOCAL_AI_CONFIG: 'local_ai_config_v1',
    CALM_MODE_ENABLED: 'calm_mode_enabled',
    LEGACY_USER_DATA_MIGRATED: '__migration_legacy_user_data_v1',
    LEGACY_OFFLINE_MIGRATED: '__migration_legacy_offline_articles_v1',
    LEGACY_CUTOVER_COMPLETED: '__migration_legacy_cutover_v1',
});

export type PreferenceKey = (typeof PREFERENCE_KEYS)[keyof typeof PREFERENCE_KEYS] | (string & {});

export async function getPreference<T = unknown>(key: string, defaultValue: T = null as T): Promise<T> {
    const db = await getDatabase();
    const rows = await db.select<PreferenceValueRow>('SELECT value_json FROM preferences WHERE key = ?', [key]);
    if (!rows.length) {
        return defaultValue;
    }
    return JSON.parse(rows[0].value_json) as T;
}

export async function setPreference<T>(key: string, value: T): Promise<T> {
    const db = await getDatabase();
    const now = Date.now();
    await db.execute(
        `INSERT INTO preferences (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
        [key, JSON.stringify(value), now]
    );
    return value;
}

export async function deletePreference(key: string): Promise<void> {
    const db = await getDatabase();
    await db.execute('DELETE FROM preferences WHERE key = ?', [key]);
}

export async function getAllPreferences(): Promise<Record<string, unknown>> {
    const db = await getDatabase();
    const rows = await db.select<PreferenceEntryRow>('SELECT key, value_json FROM preferences');
    const result: Record<string, unknown> = {};
    for (const row of rows) {
        result[row.key] = JSON.parse(row.value_json) as unknown;
    }
    return result;
}

export async function getSettings<T extends Record<string, unknown> = AppSettings>(defaultSettings: T): Promise<T> {
    const saved = await getPreference<Record<string, unknown> | null>(PREFERENCE_KEYS.APP_SETTINGS, null);
    return normalizeSettings(saved, defaultSettings) as T;
}

export async function saveSettings<T extends Record<string, unknown> = AppSettings>(settings: T): Promise<T> {
    return setPreference(PREFERENCE_KEYS.APP_SETTINGS, settings);
}
