import {
    READING_HISTORY_VERSION,
    createEmptyHistory,
    getReadingHistory,
    recordArticleReadInDb,
    recordArticlesReadInDb,
    clearReadingHistoryInDb,
} from './database/repositories/readingHistoryRepository.js';

export const READING_HISTORY_KEY = 'reading_history_v1';
export const LEGACY_READ_IDS_KEY = 'read_news_ids';
export const LEGACY_ACTIVITY_LOG_KEY = 'read_activity_log';
export { READING_HISTORY_VERSION, createEmptyHistory };

const isPlainObject = (val) => val !== null && typeof val === 'object' && !Array.isArray(val);

const safeJsonParse = (raw) => {
    if (raw === null || raw === undefined) return { ok: true, value: null };
    try {
        return { ok: true, value: JSON.parse(raw) };
    } catch (error) {
        return { ok: false, value: null, error };
    }
};

/**
 * Pure parser for legacy localStorage reading-history keys (`reading_history_v1`,
 * `read_news_ids`, `read_activity_log`). Never mutates storage.
 * Used during one-time SQLite migration (Action 3) and legacy compatibility.
 */
export const parseLegacyReadingHistory = (storage = globalThis.localStorage) => {
    if (!storage) {
        return { history: createEmptyHistory(), corrupted: false, hasLegacyData: false, migratedFromLegacyKeys: false };
    }

    const rawV1 = storage.getItem(READING_HISTORY_KEY);
    if (rawV1 !== null) {
        const parsed = safeJsonParse(rawV1);
        if (
            !parsed.ok ||
            !isPlainObject(parsed.value) ||
            parsed.value.version !== READING_HISTORY_VERSION ||
            !isPlainObject(parsed.value.records)
        ) {
            return {
                history: createEmptyHistory(),
                corrupted: true,
                hasLegacyData: true,
                migratedFromLegacyKeys: false,
                error: parsed.error || new Error('Malformed reading history format'),
            };
        }

        const cleanRecords = {};
        for (const [id, rec] of Object.entries(parsed.value.records)) {
            if (!id || !isPlainObject(rec)) continue;
            cleanRecords[id] = {
                id: String(rec.id || id),
                readAt: typeof rec.readAt === 'string' ? rec.readAt : null,
                dateKey: typeof rec.dateKey === 'string' ? rec.dateKey : null,
                category: typeof rec.category === 'string' && rec.category ? rec.category : null,
                source: typeof rec.source === 'string' && rec.source ? rec.source : null,
                sourceId: typeof rec.sourceId === 'string' && rec.sourceId ? rec.sourceId : null,
            };
        }

        return {
            history: { version: READING_HISTORY_VERSION, records: cleanRecords },
            corrupted: false,
            hasLegacyData: true,
            migratedFromLegacyKeys: false,
        };
    }

    const rawIds = storage.getItem(LEGACY_READ_IDS_KEY);
    const rawLog = storage.getItem(LEGACY_ACTIVITY_LOG_KEY);

    if (rawIds === null && rawLog === null) {
        return { history: createEmptyHistory(), corrupted: false, hasLegacyData: false, migratedFromLegacyKeys: false };
    }

    let corrupted = false;
    const records = {};

    const parsedLog = safeJsonParse(rawLog);
    const idToDateKey = new Map();
    if (!parsedLog.ok || (parsedLog.value !== null && !isPlainObject(parsedLog.value))) {
        corrupted = true;
    } else if (isPlainObject(parsedLog.value)) {
        for (const [dateKey, ids] of Object.entries(parsedLog.value)) {
            if (!Array.isArray(ids)) continue;
            for (const id of ids) {
                if (typeof id === 'string' && id) {
                    idToDateKey.set(id, dateKey);
                    if (!records[id]) {
                        records[id] = {
                            id,
                            readAt: null,
                            dateKey,
                            category: null,
                            source: null,
                            sourceId: null,
                        };
                    }
                }
            }
        }
    }

    const parsedIds = safeJsonParse(rawIds);
    if (!parsedIds.ok || (parsedIds.value !== null && !Array.isArray(parsedIds.value))) {
        corrupted = true;
    } else if (Array.isArray(parsedIds.value)) {
        for (const id of parsedIds.value) {
            if (typeof id === 'string' && id && !records[id]) {
                records[id] = {
                    id,
                    readAt: null,
                    dateKey: idToDateKey.get(id) || null,
                    category: null,
                    source: null,
                    sourceId: null,
                };
            }
        }
    }

    return {
        history: { version: READING_HISTORY_VERSION, records },
        corrupted,
        hasLegacyData: true,
        migratedFromLegacyKeys: true,
    };
};

/**
 * Loads persistent reading history from SQLite.
 */
export const loadReadingHistoryAsync = async () => {
    const history = await getReadingHistory();
    return { history, corrupted: false };
};

/**
 * Persists a single article read event to SQLite and returns the updated history object.
 */
export const recordArticleReadAsync = async (history, article, readDate = new Date()) => {
    if (!article || !article.id) return history;
    const record = await recordArticleReadInDb(article, readDate);
    if (!record) return history;
    return {
        version: READING_HISTORY_VERSION,
        records: {
            ...(history?.records || {}),
            [record.id]: record,
        },
    };
};

/**
 * Persists multiple article read events atomically to SQLite and returns the updated history object.
 */
export const recordArticlesReadAsync = async (history, articles, readDate = new Date()) => {
    const validArticles = (Array.isArray(articles) ? articles : []).filter(
        (article) => article && article.id
    );
    if (validArticles.length === 0) return history;

    const records = await recordArticlesReadInDb(validArticles, readDate);
    if (!records || records.length === 0) return history;

    const nextRecords = { ...(history?.records || {}) };
    for (const record of records) {
        nextRecords[record.id] = record;
    }

    return {
        version: READING_HISTORY_VERSION,
        records: nextRecords,
    };
};

/**
 * Clears all reading history rows in SQLite.
 */
export const clearReadingHistoryAsync = async () => {
    return clearReadingHistoryInDb();
};

export const getReadIdsSet = (history) => {
    return new Set(Object.keys(history?.records || {}));
};

/**
 * Derives totals, category/source breakdowns, reading level, and heatmap activity
 * solely from persistent reading history records (independent of current feed).
 */
export const computeReadingStats = (history) => {
    const records = Object.values(history?.records || {});
    const totalRead = records.length;

    const categoryCounts = {};
    const sourceCounts = {};
    const activityLog = {};

    for (const rec of records) {
        if (rec.category) {
            categoryCounts[rec.category] = (categoryCounts[rec.category] || 0) + 1;
        }
        if (rec.source) {
            sourceCounts[rec.source] = (sourceCounts[rec.source] || 0) + 1;
        }
        if (rec.dateKey) {
            if (!activityLog[rec.dateKey]) activityLog[rec.dateKey] = [];
            if (!activityLog[rec.dateKey].includes(rec.id)) {
                activityLog[rec.dateKey].push(rec.id);
            }
        }
    }

    const categoryData = Object.entries(categoryCounts)
        .map(([name, value]) => ({ name, value }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 5);

    let favoriteSource = { name: '-', count: 0 };
    for (const [name, count] of Object.entries(sourceCounts)) {
        if (count > favoriteSource.count) {
            favoriteSource = { name, count };
        }
    }

    let level = 'Newcomer';
    if (totalRead > 10) level = 'Regular Reader';
    if (totalRead > 50) level = 'News Buff';
    if (totalRead > 100) level = 'Knowledge Seeker';

    return {
        totalRead,
        categoryData,
        favoriteSource,
        level,
        activityLog,
    };
};
