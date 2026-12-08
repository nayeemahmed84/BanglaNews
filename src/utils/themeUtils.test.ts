import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    normalizeSettings,
    applyDocumentTheme,
    LEGACY_THEME_KEY,
    APP_SETTINGS_KEY,
} from './themeUtils.js';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers.js';
import { migrateLegacyUserDataOnce } from '../services/database/legacyUserDataMigration.js';
import { getSettings, saveSettings } from '../services/database/repositories/preferencesRepository.js';

const BASE_DEFAULTS = {
    sources: [{ id: 's1', name: 'Source 1', url: 'https://example.com/rss', homepage: 'https://example.com', color: '#000000' }],
    enabledSources: ['s1'],
    theme: 'light',
    fontSize: 16,
};

describe('Single source of truth for theme state (SQLite-backed)', () => {
    beforeEach(async () => {
        localStorage.clear();
        document.documentElement.removeAttribute('data-theme');
        await setupTestDatabase();
    });

    afterEach(async () => {
        await teardownTestDatabase();
    });

    it('migrates legacy theme key into SQLite app_settings once when app_settings.theme is absent', async () => {
        localStorage.setItem(LEGACY_THEME_KEY, 'dark');

        const migration = await migrateLegacyUserDataOnce({ defaultSettings: BASE_DEFAULTS as never });
        expect(migration.migrated).toBe(true);

        const loaded = await getSettings(BASE_DEFAULTS);
        expect(loaded.theme).toBe('dark');

        // Updating SQLite theme is not overwritten by repeated migration
        await saveSettings({ ...loaded, theme: 'light' });
        await migrateLegacyUserDataOnce({ defaultSettings: BASE_DEFAULTS as never });
        const afterSecondMigration = await getSettings(BASE_DEFAULTS);
        expect(afterSecondMigration.theme).toBe('light');
    });

    it('prefers authoritative app_settings.theme over stale legacy theme key', () => {
        const loaded = normalizeSettings({ ...BASE_DEFAULTS, theme: 'light' }, BASE_DEFAULTS, 'dark');
        expect(loaded.theme).toBe('light');
    });

    it('applies document theme consistently across save and reload', async () => {
        const darkSettings = { ...BASE_DEFAULTS, theme: 'dark' };
        await saveSettings(darkSettings);
        applyDocumentTheme(darkSettings.theme);
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

        const reloaded = await getSettings(BASE_DEFAULTS);
        expect(reloaded.theme).toBe('dark');

        await saveSettings({ ...BASE_DEFAULTS, theme: 'light' });
        const afterLight = await getSettings(BASE_DEFAULTS);
        applyDocumentTheme(afterLight.theme);
        expect(afterLight.theme).toBe('light');
        expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    });

    it('uses pure normalizeSettings helper without requiring localStorage', () => {
        const merged = normalizeSettings({ theme: 'dark', fontSize: 20 }, BASE_DEFAULTS);
        expect(merged.theme).toBe('dark');
        expect(merged.fontSize).toBe(20);
        expect(merged.sources).toEqual(BASE_DEFAULTS.sources);
        expect(APP_SETTINGS_KEY).toBe('app_settings');
    });

    it('migrates legacy redirected source URLs in saved settings', () => {
        const merged = normalizeSettings(
            {
                sources: [
                    {
                        id: 'daily-star',
                        name: 'ডেইলি স্টার বাংলা',
                        url: 'https://www.thedailystar.net/bangla/feed',
                        homepage: 'https://www.thedailystar.net/bangla',
                        color: '#0891b2',
                    },
                    {
                        id: 'bonikbarta',
                        name: 'বণিক বার্তা',
                        url: 'https://bonikbarta.net/feed',
                        homepage: 'https://bonikbarta.net',
                        color: '#1e3a8a',
                    },
                ],
            },
            BASE_DEFAULTS
        );

        expect(merged.sources[0].homepage).toBe('https://bangla.thedailystar.net');
        expect(merged.sources[0].url).toBe('https://bangla.thedailystar.net/rss.xml');
        expect(merged.sources[1].homepage).toBe('https://www.bonikbarta.com');
        expect(merged.sources[1].url).toBe('https://www.bonikbarta.com/feed');
    });
});
