import { getDatabase } from '../index.js';
import { DatabaseError } from '../errors.js';

function normalizeOfflineArticle(article, fallbackSavedAt = Date.now()) {
    if (!article || typeof article !== 'object' || Array.isArray(article)) {
        throw new DatabaseError('Offline article must be a valid object.', {
            code: 'DB_INVALID_ARGUMENT',
        });
    }
    const id = typeof article.id === 'string' && article.id.trim().length > 0 ? article.id : null;
    if (!id) {
        throw new DatabaseError('Offline article must have a non-empty string id.', {
            code: 'DB_INVALID_ARGUMENT',
        });
    }
    const savedAt =
        typeof article.savedAt === 'number' && Number.isFinite(article.savedAt)
            ? article.savedAt
            : fallbackSavedAt;

    return {
        ...article,
        id,
        savedAt,
    };
}

export async function saveOfflineArticleInDb(article, { savedAt = Date.now() } = {}) {
    const normalized = normalizeOfflineArticle({ ...article, savedAt }, savedAt);
    const db = await getDatabase();
    await db.execute(
        `INSERT INTO offline_articles (article_id, saved_at, article_json)
         VALUES (?, ?, ?)
         ON CONFLICT(article_id) DO UPDATE SET
           saved_at = excluded.saved_at,
           article_json = excluded.article_json`,
        [normalized.id, normalized.savedAt, JSON.stringify(normalized)]
    );
    return true;
}

export async function getOfflineArticlesFromDb() {
    const db = await getDatabase();
    const rows = await db.select(
        'SELECT article_id, saved_at, article_json FROM offline_articles ORDER BY saved_at DESC, article_id ASC'
    );
    const results = [];
    for (const row of rows) {
        const parsed = JSON.parse(row.article_json);
        results.push({
            ...parsed,
            id: row.article_id,
            savedAt: Number(row.saved_at),
        });
    }
    return results;
}

export async function removeOfflineArticleFromDb(id) {
    if (!id) return false;
    const db = await getDatabase();
    await db.execute('DELETE FROM offline_articles WHERE article_id = ?', [String(id)]);
    return true;
}

export async function isOfflineArticleSavedInDb(id) {
    if (!id) return false;
    const db = await getDatabase();
    const rows = await db.select(
        'SELECT 1 AS found FROM offline_articles WHERE article_id = ? LIMIT 1',
        [String(id)]
    );
    return rows.length > 0;
}

/**
 * Atomically replaces the entire set of offline articles in a single transaction.
 * If validation or any insert fails, the transaction rolls back and preserves the prior saved set.
 */
export async function replaceOfflineArticlesInDb(articles = []) {
    if (!Array.isArray(articles)) {
        throw new DatabaseError('replaceOfflineArticles requires an array.', {
            code: 'DB_INVALID_ARGUMENT',
        });
    }

    const now = Date.now();
    const normalizedList = articles.map((article) => normalizeOfflineArticle(article, now));

    const db = await getDatabase();
    await db.transaction(async (tx) => {
        await tx.execute('DELETE FROM offline_articles');
        for (const item of normalizedList) {
            await tx.execute(
                `INSERT INTO offline_articles (article_id, saved_at, article_json)
                 VALUES (?, ?, ?)
                 ON CONFLICT(article_id) DO UPDATE SET
                   saved_at = excluded.saved_at,
                   article_json = excluded.article_json`,
                [item.id, item.savedAt, JSON.stringify(item)]
            );
        }
    });

    return true;
}
