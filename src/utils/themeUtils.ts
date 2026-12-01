import type { AppSettings } from '../types';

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
    }

    const hasValidSettingsTheme = Boolean(isValidTheme(parsedObj.theme));
    if (!hasValidSettingsTheme && isValidTheme(legacyTheme)) {
        merged.theme = legacyTheme;
    } else if (!isValidTheme(merged.theme)) {
        merged.theme = defaultSettings.theme;
    }

    return merged;
};
