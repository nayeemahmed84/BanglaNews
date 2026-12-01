import { getDatabase } from '../index.js';
import { DatabaseError } from '../errors.js';
import type { NewsArticle } from '../../../types/index.js';

export interface OfflineArticle extends Partial<NewsArticle> {
    id: string;
    savedAt: number;
    [key: string]: unknown;
}

interface OfflineArticleRow {
    article_id: string;
    saved_at: number;
    article_json: string;
    [key: string]: unknown;
}

function normalizeOfflineArticle(article: unknown, fallbackSavedAt: number = Date.now()): OfflineArticle {
    if (!article || typeof article !== 'object' || Array.isArray(article)) {
        throw new DatabaseError('Offline article must be a valid object.', {
            code: 'DB_INVALID_ARGUMENT',
        });
    }
    const candidate = article as Record<string, unknown>;
    const id = typeof candidate.id === 'string' && candidate.id.trim().length > 0 ? candidate.id : null;
    if (!id) {
        throw new DatabaseError('Offline article must have a non-empty string id.', {
            code: 'DB_INVALID_ARGUMENT',
        });
    }
    const savedAt =
        typeof candidate.savedAt === 'number' && Number.isFinite(candidate.savedAt)
            ? candidate.savedAt
            : fallbackSavedAt;

    return {
        ...candidate,
        id,
        savedAt,
    };
}

export async function saveOfflineArticleInDb(
    article: Partial<NewsArticle> & { id: string },
    { savedAt = Date.now() }: { savedAt?: number } = {}
): Promise<boolean> {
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

export async function getOfflineArticlesFromDb(): Promise<OfflineArticle[]> {
    const db = await getDatabase();
    const rows = await db.select<OfflineArticleRow>(
        'SELECT article_id, saved_at, article_json FROM offline_articles ORDER BY saved_at DESC, article_id ASC'
    );
    const results: OfflineArticle[] = [];
    for (const row of rows) {
        const parsed = JSON.parse(row.article_json) as Record<string, unknown>;
        results.push({
            ...parsed,
            id: row.article_id,
            savedAt: Number(row.saved_at),
        });
    }
    return results;
}

export async function removeOfflineArticleFromDb(id: string | null | undefined): Promise<boolean> {
    if (!id) return false;
    const db = await getDatabase();
    await db.execute('DELETE FROM offline_articles WHERE article_id = ?', [String(id)]);
    return true;
}

export async function isOfflineArticleSavedInDb(id: string | null | undefined): Promise<boolean> {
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
export async function replaceOfflineArticlesInDb(articles: readonly unknown[] = []): Promise<boolean> {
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
