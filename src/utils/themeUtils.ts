import type { AppSettings, NewsSource } from '../types';

const LEGACY_SOURCE_URL_MIGRATIONS: Record<string, string> = {
    'https://www.thedailystar.net/bangla': 'https://bangla.thedailystar.net',
    'https://www.thedailystar.net/bangla/': 'https://bangla.thedailystar.net',
    'https://www.thedailystar.net/bangla/feed': 'https://bangla.thedailystar.net/rss.xml',
    'https://www.thedailystar.net/bangla/feed/': 'https://bangla.thedailystar.net/rss.xml',
    'https://bonikbarta.net': 'https://www.bonikbarta.com',
    'https://bonikbarta.net/': 'https://www.bonikbarta.com',
    'https://bonikbarta.net/feed': 'https://www.bonikbarta.com/feed',
    'https://bonikbarta.net/feed/': 'https://www.bonikbarta.com/feed',
};

const migrateLegacySourceUrls = (sources: NewsSource[]): NewsSource[] =>
    sources.map((src) => {
        if (!src || typeof src !== 'object') return src;
        const nextUrl = typeof src.url === 'string'
            ? (LEGACY_SOURCE_URL_MIGRATIONS[src.url.trim().toLowerCase()] ?? src.url)
            : src.url;
        const nextHomepage = typeof src.homepage === 'string'
            ? (LEGACY_SOURCE_URL_MIGRATIONS[src.homepage.trim().toLowerCase()] ?? src.homepage)
            : src.homepage;
        if (nextUrl === src.url && nextHomepage === src.homepage) {
            return src;
        }
        return {
            ...src,
            url: nextUrl,
            homepage: nextHomepage,
        };
    });

export type ThemeMode = 'light' | 'dark';

export const LEGACY_THEME_KEY = 'theme';
export const APP_SETTINGS_KEY = 'app_settings';

export const isValidTheme = (value: unknown): value is ThemeMode =>
    value === 'light' || value === 'dark';

/**
 * Applies the authoritative theme to the root document element.
 */
export const applyDocumentTheme = (
    theme: string | null | undefined,
    doc: Document | null = typeof document !== 'undefined' ? document : null
): void => {
    if (!doc?.documentElement) return;
    if (theme === 'dark') {
        doc.documentElement.setAttribute('data-theme', 'dark');
    } else {
        doc.documentElement.removeAttribute('data-theme');
    }
};

/**
 * Pure merge/validation helper for app settings.
 * Merges defaultSettings with parsed settings and optionally falls back to a
 * legacy theme value only when parsed.theme is absent or invalid.
 */
export const normalizeSettings = <T extends AppSettings>(
    parsed: unknown,
    defaultSettings: T,
    legacyTheme: string | null = null
): T => {
    const parsedObj: Partial<T> =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Partial<T>)
            : {};

    const merged: T = {
        ...defaultSettings,
        ...parsedObj,
    };

    if (!merged.sources || !Array.isArray(merged.sources)) {
        merged.sources = defaultSettings.sources;
    } else {
        merged.sources = migrateLegacySourceUrls(merged.sources);
    }

    const hasValidSettingsTheme = Boolean(isValidTheme(parsedObj.theme));
    if (!hasValidSettingsTheme && isValidTheme(legacyTheme)) {
        merged.theme = legacyTheme;
    } else if (!isValidTheme(merged.theme)) {
        merged.theme = defaultSettings.theme;
    }

    return merged;
};
