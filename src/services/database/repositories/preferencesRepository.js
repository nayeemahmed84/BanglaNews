import { getDatabase } from '../index.js';
import { normalizeSettings, APP_SETTINGS_KEY } from '../../../utils/themeUtils.js';

export const PREFERENCE_KEYS = Object.freeze({
    APP_SETTINGS: APP_SETTINGS_KEY,
    VIEW_MODE: 'view_mode',
    NEWS_FONT_SIZE: 'news_font_size',
    PHOTO_CARD_PREFS: 'photo_card_prefs',
    SETTINGS_ACTIVE_TAB: 'settings_active_tab',
    WEATHER_LOCATION_CONSENT: 'weather_location_consent',
    LAST_VISIT_TIME: 'last_visit_time',
    LEGACY_USER_DATA_MIGRATED: '__migration_legacy_user_data_v1',
    LEGACY_OFFLINE_MIGRATED: '__migration_legacy_offline_articles_v1',
    LEGACY_CUTOVER_COMPLETED: '__migration_legacy_cutover_v1',
});

export async function getPreference(key, defaultValue = null) {
    const db = await getDatabase();
    const rows = await db.select('SELECT value_json FROM preferences WHERE key = ?', [key]);
    if (!rows.length) {
        return defaultValue;
    }
    return JSON.parse(rows[0].value_json);
}

export async function setPreference(key, value) {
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

export async function deletePreference(key) {
    const db = await getDatabase();
    await db.execute('DELETE FROM preferences WHERE key = ?', [key]);
}

export async function getAllPreferences() {
    const db = await getDatabase();
    const rows = await db.select('SELECT key, value_json FROM preferences');
    const result = {};
    for (const row of rows) {
        result[row.key] = JSON.parse(row.value_json);
    }
    return result;
}

export async function getSettings(defaultSettings) {
    const saved = await getPreference(PREFERENCE_KEYS.APP_SETTINGS, null);
    return normalizeSettings(saved, defaultSettings);
}

export async function saveSettings(settings) {
    return setPreference(PREFERENCE_KEYS.APP_SETTINGS, settings);
}
