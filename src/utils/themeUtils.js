export const LEGACY_THEME_KEY = 'theme';
export const APP_SETTINGS_KEY = 'app_settings';

export const isValidTheme = (value) => value === 'light' || value === 'dark';

/**
 * Applies the authoritative theme to the root document element.
 */
export const applyDocumentTheme = (theme, doc = typeof document !== 'undefined' ? document : null) => {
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
export const normalizeSettings = (parsed, defaultSettings, legacyTheme = null) => {
    const merged = {
        ...defaultSettings,
        ...(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}),
    };

    if (!merged.sources || !Array.isArray(merged.sources)) {
        merged.sources = defaultSettings.sources;
    }

    const hasValidSettingsTheme = Boolean(parsed && typeof parsed === 'object' && isValidTheme(parsed.theme));
    if (!hasValidSettingsTheme && isValidTheme(legacyTheme)) {
        merged.theme = legacyTheme;
    } else if (!isValidTheme(merged.theme)) {
        merged.theme = defaultSettings.theme;
    }

    return merged;
};
