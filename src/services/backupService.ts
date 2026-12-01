import { getDatabase } from './database/index.js';
import {
    PREFERENCE_KEYS,
    getPreference,
} from './database/repositories/preferencesRepository.js';
import { getBookmarks } from './database/repositories/bookmarksRepository.js';
import { getFollowedTopics } from './database/repositories/followedTopicsRepository.js';
import { getReadingHistory } from './database/repositories/readingHistoryRepository.js';
import { getOfflineArticlesFromDb } from './database/repositories/offlineArticlesRepository.js';
import {
    READING_HISTORY_VERSION,
    computeReadingStats,
} from './readingHistory.js';
import type { AppSettings, ReadingHistory, ReadingHistoryRecord } from '../types';

export interface BackupOfflineArticle {
    id: string;
    title: string;
    image?: string | null;
    savedAt?: number;
    [key: string]: unknown;
}

export interface BackupPayloadData {
    settings: AppSettings;
    readingHistory: ReadingHistory;
    readIds: string[];
    readActivityLog: Record<string, string[]>;
    bookmarks: string[];
    followedTopics: string[];
    viewMode: 'grid' | 'list';
    articleFontSize: number;
    offlineArticles: BackupOfflineArticle[];
}

export interface BackupPayload {
    schema: string;
    version: number;
    exportedAt: string;
    notes: {
        cachesExcluded: boolean;
        excludedCaches: string[];
        remoteImagesRequireNetwork: boolean;
    };
    data: BackupPayloadData;
}

export interface CreateBackupResult {
    payload: BackupPayload;
    serialized: string;
    byteSize: number;
    isLarge: boolean;
}

export interface NormalizedBackup {
    isLegacySettingsOnly: boolean;
    settings: AppSettings;
    readingHistory: ReadingHistory | null;
    readIds: string[] | null;
    readActivityLog: Record<string, string[]> | null;
    bookmarks: string[] | null;
    followedTopics: string[] | null;
    viewMode: 'grid' | 'list' | null;
    articleFontSize: number | null;
    offlineArticles: BackupOfflineArticle[] | null;
}

export type ValidateBackupResult =
    | { ok: true; migratedFrom: string | null; normalized: NormalizedBackup }
    | { ok: false; error: string };

export interface RestoreBackupResult {
    ok: boolean;
    error?: string;
    migratedFrom?: string | null;
    settings?: AppSettings;
    isLegacySettingsOnly?: boolean;
}

/**
 * Backup Schema & Migration Policy:
 * - Version 2 (current): Complete validated JSON payload exported from SQLite
 *   containing settings, sources, reading history, derived read IDs and activity log,
 *   bookmarks, followed topics, view mode, article font size, and saved offline articles.
 *   Rebuildable caches (`articles`, `image_cache`, `summary_cache`) are intentionally
 *   excluded. Remote article images are stored as URLs and require network access when
 *   viewed unless cached by the browser.
 * - Version 1 (legacy): Supported via migration (settings, readIds, bookmarks, followedTopics).
 * - Legacy settings-only (no version field, has sources/enabledSources): Supported via migration.
 * - Any other version number or malformed shape is rejected before modifying SQLite.
 */
export const BACKUP_SCHEMA_ID = 'banglanews-backup';
export const BACKUP_SCHEMA_VERSION = 2;
export const LARGE_BACKUP_THRESHOLD_BYTES = 1024 * 1024; // 1 MB

const isPlainObject = (val: unknown): val is Record<string, unknown> =>
    val !== null && typeof val === 'object' && !Array.isArray(val);
const isStringArray = (val: unknown): val is string[] =>
    Array.isArray(val) && val.every((item) => typeof item === 'string' && item.trim().length > 0);

const validateSourceDefinition = (src: unknown, idx: number): string | null => {
    if (!isPlainObject(src)) {
        return `sources[${idx}] must be an object`;
    }
    if (typeof src.id !== 'string' || !src.id.trim()) {
        return `sources[${idx}].id must be a non-empty string`;
    }
    if (typeof src.name !== 'string' || !src.name.trim()) {
        return `sources[${idx}].name must be a non-empty string`;
    }
    if (!src.url && !src.homepage) {
        return `sources[${idx}] must include a url or homepage`;
    }
    return null;
};

const validateSettings = (settings: unknown): string | null => {
    if (!isPlainObject(settings)) {
        return 'settings must be an object';
    }
    if (settings.sources !== undefined) {
        if (!Array.isArray(settings.sources)) return 'settings.sources must be an array';
        for (let i = 0; i < settings.sources.length; i++) {
            const err = validateSourceDefinition(settings.sources[i], i);
            if (err) return err;
        }
    }
    if (settings.enabledSources !== undefined && !isStringArray(settings.enabledSources)) {
        return 'settings.enabledSources must be an array of source IDs';
    }
    if (settings.theme !== undefined && (typeof settings.theme !== 'string' || !['light', 'dark'].includes(settings.theme))) {
        return 'settings.theme must be "light" or "dark"';
    }
    if (settings.fontSize !== undefined && (typeof settings.fontSize !== 'number' || settings.fontSize < 10 || settings.fontSize > 32)) {
        return 'settings.fontSize must be a number between 10 and 32';
    }
    if (settings.itemsPerPage !== undefined && (typeof settings.itemsPerPage !== 'number' || settings.itemsPerPage < 5 || settings.itemsPerPage > 100)) {
        return 'settings.itemsPerPage must be a number between 5 and 100';
    }
    if (settings.refreshInterval !== undefined && (typeof settings.refreshInterval !== 'number' || settings.refreshInterval < 10000)) {
        return 'settings.refreshInterval must be a number >= 10000';
    }
    if (settings.viewDensity !== undefined && (typeof settings.viewDensity !== 'string' || !['compact', 'comfortable', 'spacious'].includes(settings.viewDensity))) {
        return 'settings.viewDensity must be compact, comfortable, or spacious';
    }
    return null;
};

const validateOfflineArticles = (articles: unknown): string | null => {
    if (!Array.isArray(articles)) return 'offlineArticles must be an array';
    for (let i = 0; i < articles.length; i++) {
        const rec = articles[i];
        if (!isPlainObject(rec)) return `offlineArticles[${i}] must be an object`;
        if (typeof rec.id !== 'string' || !rec.id.trim()) return `offlineArticles[${i}].id must be a non-empty string`;
        if (typeof rec.title !== 'string' || !rec.title.trim()) return `offlineArticles[${i}].title must be a non-empty string`;
        if (rec.image !== undefined && rec.image !== null && typeof rec.image !== 'string') {
            return `offlineArticles[${i}].image must be a URL string or null`;
        }
    }
    return null;
};

const validateActivityLog = (log: unknown): string | null => {
    if (!isPlainObject(log)) return 'readActivityLog must be an object';
    for (const [dateKey, ids] of Object.entries(log)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return `readActivityLog key "${dateKey}" must be YYYY-MM-DD`;
        if (!isStringArray(ids) && !(Array.isArray(ids) && ids.length === 0)) {
            return `readActivityLog["${dateKey}"] must be an array of article IDs`;
        }
    }
    return null;
};

const validateReadingHistory = (history: unknown): string | null => {
    if (!isPlainObject(history)) return 'readingHistory must be an object';
    if (history.version !== READING_HISTORY_VERSION) return 'readingHistory.version is unsupported';
    if (!isPlainObject(history.records)) return 'readingHistory.records must be an object';
    for (const [id, rec] of Object.entries(history.records)) {
        if (!id || !isPlainObject(rec)) return 'readingHistory.records contains an invalid entry';
    }
    return null;
};

/**
 * Builds a complete v2 JSON backup payload from SQLite repositories
 * (excluding rebuildable news, image, and summary caches).
 * Rejects explicitly if reading from SQLite fails — never returns a
 * success-shaped empty backup.
 */
export const createBackupPayload = async ({ settings = null }: { settings?: AppSettings | null } = {}): Promise<CreateBackupResult> => {
    const [
        storedSettings,
        history,
        bookmarks,
        followedTopics,
        viewModePref,
        fontSizePref,
        offlineArticles,
    ] = await Promise.all([
        settings ? Promise.resolve(settings) : getPreference(PREFERENCE_KEYS.APP_SETTINGS, {}),
        getReadingHistory(),
        getBookmarks(),
        getFollowedTopics(),
        getPreference(PREFERENCE_KEYS.VIEW_MODE, 'grid'),
        getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE, 16),
        getOfflineArticlesFromDb(),
    ]);

    const currentSettings: AppSettings =
        storedSettings && typeof storedSettings === 'object' ? (storedSettings as AppSettings) : {};
    const stats = computeReadingStats(history);
    const readIds = Object.keys(history.records || {});
    const parsedFontSize = Number(fontSizePref);
    const articleFontSize =
        Number.isFinite(parsedFontSize) && parsedFontSize >= 12 && parsedFontSize <= 28
            ? parsedFontSize
            : 16;

    const payload: BackupPayload = {
        schema: BACKUP_SCHEMA_ID,
        version: BACKUP_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        notes: {
            cachesExcluded: true,
            excludedCaches: ['articles', 'image_cache', 'summary_cache'],
            remoteImagesRequireNetwork: true,
        },
        data: {
            settings: currentSettings,
            readingHistory: history,
            readIds,
            readActivityLog: stats.activityLog,
            bookmarks: Array.isArray(bookmarks) ? bookmarks : [],
            followedTopics: Array.isArray(followedTopics) ? followedTopics : [],
            viewMode: viewModePref === 'list' ? 'list' : 'grid',
            articleFontSize,
            offlineArticles: Array.isArray(offlineArticles) ? (offlineArticles as BackupOfflineArticle[]) : [],
        },
    };

    const serialized = JSON.stringify(payload, null, 2);
    const byteSize = new Blob([serialized]).size;

    return {
        payload,
        serialized,
        byteSize,
        isLarge: byteSize >= LARGE_BACKUP_THRESHOLD_BYTES,
    };
};

/**
 * Validates and migrates a parsed backup payload (v2, v1, or legacy settings-only).
 * Returns `{ ok: true, normalized, migratedFrom }` or `{ ok: false, error }`.
 */
export const validateAndNormalizeBackup = (rawInput: unknown): ValidateBackupResult => {
    let parsed: unknown = rawInput;
    if (typeof rawInput === 'string') {
        try {
            parsed = JSON.parse(rawInput);
        } catch {
            return { ok: false, error: 'ফাইলটি বৈধ JSON ফরম্যাটে নেই।' };
        }
    }

    if (!isPlainObject(parsed)) {
        return { ok: false, error: 'ব্যাকআপ ডেটা একটি বৈধ JSON অবজেক্ট হতে হবে।' };
    }

    // Case 1: Version 2 (current schema)
    if (parsed.version === BACKUP_SCHEMA_VERSION) {
        if (!isPlainObject(parsed.data)) {
            return { ok: false, error: 'ব্যাকআপের "data" অংশ অনুপস্থিত বা ত্রুটিপূর্ণ।' };
        }
        const d = parsed.data;
        const settingsErr = validateSettings(d.settings);
        if (settingsErr) return { ok: false, error: `সেটিংস ত্রুটিপূর্ণ: ${settingsErr}` };

        if (d.readIds !== undefined && !Array.isArray(d.readIds)) {
            return { ok: false, error: 'readIds অবশ্যই একটি অ্যারে হতে হবে।' };
        }
        if (d.readIds && !d.readIds.every((id) => typeof id === 'string' && id.trim().length > 0)) {
            return { ok: false, error: 'readIds-এ অবৈধ আইডি পাওয়া গেছে।' };
        }
        if (d.bookmarks !== undefined && !(Array.isArray(d.bookmarks) && d.bookmarks.every((id) => typeof id === 'string' && id.trim().length > 0))) {
            return { ok: false, error: 'bookmarks অবশ্যই বৈধ আইডির অ্যারে হতে হবে।' };
        }
        if (d.followedTopics !== undefined && !(Array.isArray(d.followedTopics) && d.followedTopics.every((t) => typeof t === 'string' && t.trim().length > 0))) {
            return { ok: false, error: 'followedTopics অবশ্যই বৈধ টপিকের অ্যারে হতে হবে।' };
        }
        if (d.readActivityLog !== undefined) {
            const logErr = validateActivityLog(d.readActivityLog);
            if (logErr) return { ok: false, error: `পড়ার অ্যাক্টিভিটি লগ ত্রুটিপূর্ণ: ${logErr}` };
        }
        if (d.readingHistory !== undefined) {
            const histErr = validateReadingHistory(d.readingHistory);
            if (histErr) return { ok: false, error: `পড়ার ইতিহাস ত্রুটিপূর্ণ: ${histErr}` };
        }
        if (d.viewMode !== undefined && (typeof d.viewMode !== 'string' || !['grid', 'list'].includes(d.viewMode))) {
            return { ok: false, error: 'viewMode অবশ্যই "grid" অথবা "list" হতে হবে।' };
        }
        if (d.articleFontSize !== undefined && (typeof d.articleFontSize !== 'number' || d.articleFontSize < 12 || d.articleFontSize > 28)) {
            return { ok: false, error: 'articleFontSize অবশ্যই ১২ থেকে ২৮ এর মধ্যে সংখ্যা হতে হবে।' };
        }
        if (d.offlineArticles !== undefined) {
            const offErr = validateOfflineArticles(d.offlineArticles);
            if (offErr) return { ok: false, error: `অফলাইন আর্টিকেল ডেটা ত্রুটিপূর্ণ: ${offErr}` };
        }

        const typedReadIds = (d.readIds as string[] | undefined) || [];
        const typedActivityLog = (d.readActivityLog as Record<string, string[]> | undefined) || {};

        // If readingHistory wasn't included in a partial v2 payload, derive it from readIds / readActivityLog
        let normalizedHistory: ReadingHistory | null = (d.readingHistory as ReadingHistory | undefined) || null;
        if (!normalizedHistory && (Array.isArray(d.readIds) || isPlainObject(d.readActivityLog))) {
            const records: Record<string, ReadingHistoryRecord> = {};
            if (isPlainObject(d.readActivityLog)) {
                for (const [dateKey, ids] of Object.entries(typedActivityLog)) {
                    for (const id of ids) {
                        records[id] = { id, readAt: null, dateKey, category: null, source: null, sourceId: null };
                    }
                }
            }
            for (const id of typedReadIds) {
                if (!records[id]) {
                    records[id] = { id, readAt: null, dateKey: null, category: null, source: null, sourceId: null };
                }
            }
            normalizedHistory = { version: READING_HISTORY_VERSION, records };
        }

        return {
            ok: true,
            migratedFrom: null,
            normalized: {
                isLegacySettingsOnly: false,
                settings: d.settings as AppSettings,
                readingHistory: normalizedHistory,
                readIds: typedReadIds,
                readActivityLog: typedActivityLog,
                bookmarks: (d.bookmarks as string[] | undefined) || [],
                followedTopics: (d.followedTopics as string[] | undefined) || [],
                viewMode: (d.viewMode as 'grid' | 'list' | undefined) || 'grid',
                articleFontSize: (d.articleFontSize as number | undefined) ?? 16,
                offlineArticles: (d.offlineArticles as BackupOfflineArticle[] | undefined) || [],
            },
        };
    }

    // Case 2: Version 1 (legacy full backup)
    if (parsed.version === 1) {
        if (!parsed.settings) {
            return { ok: false, error: 'v1 ব্যাকআপে settings অনুপস্থিত।' };
        }
        const settingsErr = validateSettings(parsed.settings);
        if (settingsErr) return { ok: false, error: `v1 সেটিংস ত্রুটিপূর্ণ: ${settingsErr}` };

        if (parsed.readIds !== undefined && !(Array.isArray(parsed.readIds) && parsed.readIds.every((id) => typeof id === 'string'))) {
            return { ok: false, error: 'v1 ব্যাকআপে readIds ত্রুটিপূর্ণ।' };
        }
        if (parsed.bookmarks !== undefined && !(Array.isArray(parsed.bookmarks) && parsed.bookmarks.every((id) => typeof id === 'string'))) {
            return { ok: false, error: 'v1 ব্যাকআপে bookmarks ত্রুটিপূর্ণ।' };
        }
        if (parsed.followedTopics !== undefined && !(Array.isArray(parsed.followedTopics) && parsed.followedTopics.every((t) => typeof t === 'string'))) {
            return { ok: false, error: 'v1 ব্যাকআপে followedTopics ত্রুটিপূর্ণ।' };
        }

        const readIds = (parsed.readIds as string[] | undefined) || [];
        const migratedRecords: Record<string, ReadingHistoryRecord> = {};
        for (const id of readIds) {
            migratedRecords[id] = {
                id,
                readAt: null,
                dateKey: null,
                category: null,
                source: null,
                sourceId: null,
            };
        }

        return {
            ok: true,
            migratedFrom: 'v1',
            normalized: {
                isLegacySettingsOnly: false,
                settings: parsed.settings as AppSettings,
                readingHistory: { version: READING_HISTORY_VERSION, records: migratedRecords },
                readIds,
                readActivityLog: {},
                bookmarks: (parsed.bookmarks as string[] | undefined) || [],
                followedTopics: (parsed.followedTopics as string[] | undefined) || [],
                viewMode: null,
                articleFontSize: null,
                offlineArticles: null,
            },
        };
    }

    // Case 3: Unsupported explicit version
    if (parsed.version !== undefined) {
        return {
            ok: false,
            error: `অসমর্থিত ব্যাকআপ সংস্করণ (version: ${String(parsed.version)})। শুধুমাত্র সংস্করণ ১ এবং ২ সমর্থিত।`,
        };
    }

    // Case 4: Legacy settings-only JSON
    if (parsed.sources || parsed.enabledSources) {
        const settingsErr = validateSettings(parsed);
        if (settingsErr) return { ok: false, error: `লিগ্যাসি সেটিংস ত্রুটিপূর্ণ: ${settingsErr}` };

        return {
            ok: true,
            migratedFrom: 'legacy-settings',
            normalized: {
                isLegacySettingsOnly: true,
                settings: parsed as AppSettings,
                readingHistory: null,
                readIds: null,
                readActivityLog: null,
                bookmarks: null,
                followedTopics: null,
                viewMode: null,
                articleFontSize: null,
                offlineArticles: null,
            },
        };
    }

    return { ok: false, error: 'অবৈধ ব্যাকআপ ফরম্যাট।' };
};

/**
 * Atomically restores a validated backup into SQLite inside a single transaction.
 * Validation completes before any write; any SQL failure rolls back the entire
 * transaction and leaves prior database state unchanged.
 * Rebuildable caches are never modified by restore.
 */
export const restoreBackupAtomically = async (rawInput: unknown): Promise<RestoreBackupResult> => {
    const validation = validateAndNormalizeBackup(rawInput);
    if (!validation.ok) {
        return { ok: false, error: validation.error };
    }

    const { normalized, migratedFrom } = validation;
    const now = Date.now();

    try {
        const db = await getDatabase();
        await db.transaction(async (tx) => {
            const upsertPref = async (key: string, value: unknown): Promise<void> => {
                await tx.execute(
                    `INSERT INTO preferences (key, value_json, updated_at)
                     VALUES (?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET
                       value_json = excluded.value_json,
                       updated_at = excluded.updated_at`,
                    [key, JSON.stringify(value), now]
                );
            };

            await upsertPref(PREFERENCE_KEYS.APP_SETTINGS, normalized.settings);

            if (!normalized.isLegacySettingsOnly) {
                if (normalized.readingHistory) {
                    await tx.execute('DELETE FROM reading_history');
                    for (const [key, rec] of Object.entries(normalized.readingHistory.records || {})) {
                        if (!key || !rec || typeof rec !== 'object') continue;
                        const id = String(rec.id || key);
                        await tx.execute(
                            `INSERT OR REPLACE INTO reading_history
                             (article_id, read_at, date_key, category, source, source_id)
                             VALUES (?, ?, ?, ?, ?, ?)`,
                            [
                                id,
                                typeof rec.readAt === 'string' ? rec.readAt : null,
                                typeof rec.dateKey === 'string' ? rec.dateKey : null,
                                typeof rec.category === 'string' && rec.category ? rec.category : null,
                                typeof rec.source === 'string' && rec.source ? rec.source : null,
                                typeof rec.sourceId === 'string' && rec.sourceId ? rec.sourceId : null,
                            ]
                        );
                    }
                }

                if (normalized.bookmarks !== null) {
                    await tx.execute('DELETE FROM bookmarks');
                    const seen = new Set<string>();
                    let idx = 0;
                    for (const id of normalized.bookmarks) {
                        if (typeof id !== 'string' || !id || seen.has(id)) continue;
                        seen.add(id);
                        await tx.execute(
                            'INSERT INTO bookmarks (article_id, created_at) VALUES (?, ?)',
                            [id, now + idx]
                        );
                        idx += 1;
                    }
                }

                if (normalized.followedTopics !== null) {
                    await tx.execute('DELETE FROM followed_topics');
                    const seen = new Set<string>();
                    let idx = 0;
                    for (const topic of normalized.followedTopics) {
                        if (typeof topic !== 'string') continue;
                        const trimmed = topic.trim();
                        if (!trimmed || seen.has(trimmed)) continue;
                        seen.add(trimmed);
                        await tx.execute(
                            'INSERT INTO followed_topics (topic, created_at) VALUES (?, ?)',
                            [trimmed, now + idx]
                        );
                        idx += 1;
                    }
                }

                if (normalized.viewMode !== null) {
                    await upsertPref(PREFERENCE_KEYS.VIEW_MODE, normalized.viewMode);
                }

                if (normalized.articleFontSize !== null) {
                    await upsertPref(PREFERENCE_KEYS.NEWS_FONT_SIZE, normalized.articleFontSize);
                }

                if (Array.isArray(normalized.offlineArticles)) {
                    await tx.execute('DELETE FROM offline_articles');
                    for (const art of normalized.offlineArticles) {
                        const savedAt =
                            typeof art.savedAt === 'number' && Number.isFinite(art.savedAt)
                                ? art.savedAt
                                : now;
                        const normalizedArt = { ...art, savedAt };
                        await tx.execute(
                            `INSERT OR REPLACE INTO offline_articles (article_id, saved_at, article_json)
                             VALUES (?, ?, ?)`,
                            [art.id, savedAt, JSON.stringify(normalizedArt)]
                        );
                    }
                }
            }
        });

        return {
            ok: true,
            migratedFrom,
            settings: normalized.settings,
            isLegacySettingsOnly: normalized.isLegacySettingsOnly,
        };
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Storage error';
        return {
            ok: false,
            error: `ব্যাকআপ সংরক্ষণে ত্রুটি হয়েছে, পূর্বের ডেটা অক্ষত রাখা হয়েছে: ${message}`,
        };
    }
};
