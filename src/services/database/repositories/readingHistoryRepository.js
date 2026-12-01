import { getDatabase } from '../index.js';

export const READING_HISTORY_VERSION = 1;

export const createEmptyHistory = () => ({
    version: READING_HISTORY_VERSION,
    records: {},
});

const getDateKey = (date = new Date()) => {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return new Date().toISOString().split('T')[0];
    return d.toISOString().split('T')[0];
};

export async function getReadingHistory() {
    const db = await getDatabase();
    const rows = await db.select(
        'SELECT article_id, read_at, date_key, category, source, source_id FROM reading_history'
    );
    const records = {};
    for (const row of rows) {
        records[row.article_id] = {
            id: row.article_id,
            readAt: row.read_at ?? null,
            dateKey: row.date_key ?? null,
            category: row.category ?? null,
            source: row.source ?? null,
            sourceId: row.source_id ?? null,
        };
    }
    return {
        version: READING_HISTORY_VERSION,
        records,
    };
}

export async function recordArticleReadInDb(article, readDate = new Date()) {
    if (!article || !article.id) return null;
    const id = String(article.id);
    const dateObj = readDate instanceof Date ? readDate : new Date(readDate);
    const iso = Number.isNaN(dateObj.getTime()) ? new Date().toISOString() : dateObj.toISOString();
    const dateKey = getDateKey(dateObj);

    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const existingRows = await tx.select(
            'SELECT article_id, read_at, date_key, category, source, source_id FROM reading_history WHERE article_id = ?',
            [id]
        );
        const existing = existingRows[0] || null;

        const record = {
            id,
            readAt: existing?.read_at || iso,
            dateKey: existing?.date_key || dateKey,
            category: article.category || existing?.category || null,
            source: article.source || existing?.source || null,
            sourceId: article.sourceId || existing?.source_id || null,
        };

        await tx.execute(
            `INSERT INTO reading_history (article_id, read_at, date_key, category, source, source_id)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(article_id) DO UPDATE SET
               read_at = excluded.read_at,
               date_key = excluded.date_key,
               category = excluded.category,
               source = excluded.source,
               source_id = excluded.source_id`,
            [record.id, record.readAt, record.dateKey, record.category, record.source, record.sourceId]
        );

        return record;
    });
}

export async function recordArticlesReadInDb(articles, readDate = new Date()) {
    const validArticles = (Array.isArray(articles) ? articles : []).filter(
        (article) => article && article.id
    );
    if (validArticles.length === 0) return [];

    const dateObj = readDate instanceof Date ? readDate : new Date(readDate);
    const iso = Number.isNaN(dateObj.getTime()) ? new Date().toISOString() : dateObj.toISOString();
    const dateKey = getDateKey(dateObj);

    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const records = [];
        const seenIds = new Set();

        for (const article of validArticles) {
            const id = String(article.id);
            if (seenIds.has(id)) continue;
            seenIds.add(id);

            const existingRows = await tx.select(
                'SELECT article_id, read_at, date_key, category, source, source_id FROM reading_history WHERE article_id = ?',
                [id]
            );
            const existing = existingRows[0] || null;

            const record = {
                id,
                readAt: existing?.read_at || iso,
                dateKey: existing?.date_key || dateKey,
                category: article.category || existing?.category || null,
                source: article.source || existing?.source || null,
                sourceId: article.sourceId || existing?.source_id || null,
            };

            await tx.execute(
                `INSERT INTO reading_history (article_id, read_at, date_key, category, source, source_id)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(article_id) DO UPDATE SET
                   read_at = excluded.read_at,
                   date_key = excluded.date_key,
                   category = excluded.category,
                   source = excluded.source,
                   source_id = excluded.source_id`,
                [record.id, record.readAt, record.dateKey, record.category, record.source, record.sourceId]
            );

            records.push(record);
        }

        return records;
    });
}

export async function replaceReadingHistoryInDb(history) {
    const db = await getDatabase();
    const records = history?.records || {};
    await db.transaction(async (tx) => {
        await tx.execute('DELETE FROM reading_history');
        for (const [key, rec] of Object.entries(records)) {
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
    });
}

export async function clearReadingHistoryInDb() {
    const db = await getDatabase();
    await db.execute('DELETE FROM reading_history');
    return createEmptyHistory();
}
