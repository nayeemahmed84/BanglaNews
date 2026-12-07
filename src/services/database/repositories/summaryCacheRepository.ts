import { getDatabase } from '../index.js';
import { MAX_AGE_DAYS } from '../../../utils/dateUtils.js';

export const SUMMARY_CACHE_MAX_ENTRIES = 300;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const SUMMARY_CACHE_TTL_MS = MAX_AGE_DAYS * MS_PER_DAY;

interface SummaryCacheRow {
    cache_key: string;
    summary: string;
    created_at?: number;
    [key: string]: unknown;
}

interface CountRow {
    count: number;
    [key: string]: unknown;
}

export interface SaveSummaryParams {
    cacheKey: string;
    articleId?: string | null;
    contentHash?: string | null;
    summary: string;
    now?: number;
    maxEntries?: number;
}

export async function getSummaryFromDb(
    cacheKey: string,
    { now = Date.now(), maxAgeMs = SUMMARY_CACHE_TTL_MS }: { now?: number; maxAgeMs?: number } = {}
): Promise<string | null> {
    if (!cacheKey) return null;
    const db = await getDatabase();
    const rows = await db.select<SummaryCacheRow>(
        'SELECT cache_key, summary, created_at FROM summary_cache WHERE cache_key = ?',
        [cacheKey]
    );
    if (!rows.length) {
        return null;
    }

    const createdAt = rows[0].created_at;
    if (typeof createdAt === 'number' && maxAgeMs > 0 && createdAt <= now - maxAgeMs) {
        await db.execute('DELETE FROM summary_cache WHERE cache_key = ?', [cacheKey]);
        return null;
    }

    await db.execute(
        'UPDATE summary_cache SET last_accessed = ? WHERE cache_key = ?',
        [now, cacheKey]
    );
    return rows[0].summary;
}

export async function saveSummaryToDb({
    cacheKey,
    articleId = null,
    contentHash,
    summary,
    now = Date.now(),
    maxEntries = SUMMARY_CACHE_MAX_ENTRIES,
}: SaveSummaryParams): Promise<boolean> {
    if (!cacheKey || !summary || typeof summary !== 'string' || summary.trim().length === 0) {
        return false;
    }

    const db = await getDatabase();
    await db.transaction(async (tx) => {
        await tx.execute(
            `INSERT INTO summary_cache (cache_key, article_id, content_hash, summary, created_at, last_accessed)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(cache_key) DO UPDATE SET
               article_id = excluded.article_id,
               content_hash = excluded.content_hash,
               summary = excluded.summary,
               last_accessed = excluded.last_accessed`,
            [
                cacheKey,
                articleId ? String(articleId) : null,
                String(contentHash || ''),
                summary.trim(),
                now,
                now,
            ]
        );

        const countRows = await tx.select<CountRow>('SELECT COUNT(*) AS count FROM summary_cache');
        const total = Number(countRows[0]?.count ?? 0);
        if (total > maxEntries) {
            const overflow = total - maxEntries;
            await tx.execute(
                `DELETE FROM summary_cache
                 WHERE cache_key IN (
                   SELECT cache_key FROM summary_cache
                   ORDER BY last_accessed ASC, cache_key ASC
                   LIMIT ?
                 )`,
                [overflow]
            );
        }
    });

    return true;
}

export const FULL_SUMMARY_KEY_PREFIX = 'full_v2::';

export function getFullSummaryCacheKey(articleId: string): string {
    return `${FULL_SUMMARY_KEY_PREFIX}${articleId}`;
}

export async function getFullSummaryFromDb(
    articleId: string | null | undefined,
    { now = Date.now() }: { now?: number } = {}
): Promise<string | null> {
    if (!articleId) return null;
    return getSummaryFromDb(getFullSummaryCacheKey(String(articleId)), { now });
}

export async function saveFullSummaryToDb({
    articleId,
    contentHash = '',
    summary,
    now = Date.now(),
    maxEntries = SUMMARY_CACHE_MAX_ENTRIES,
}: {
    articleId: string;
    contentHash?: string;
    summary: string;
    now?: number;
    maxEntries?: number;
}): Promise<boolean> {
    if (!articleId) return false;
    return saveSummaryToDb({
        cacheKey: getFullSummaryCacheKey(String(articleId)),
        articleId: String(articleId),
        contentHash,
        summary,
        now,
        maxEntries,
    });
}

export async function pruneOldSummaries({
    now = Date.now(),
    retentionDays = MAX_AGE_DAYS,
}: { now?: number; retentionDays?: number } = {}): Promise<number> {
    if (retentionDays <= 0) return 0;
    const db = await getDatabase();
    const cutoff = now - retentionDays * MS_PER_DAY;
    const result = await db.execute(
        `DELETE FROM summary_cache
         WHERE created_at < ?
            OR (
                article_id IS NOT NULL
                AND article_id NOT IN (SELECT id FROM articles)
            )`,
        [cutoff]
    );
    return Number(result?.rowsAffected ?? 0);
}

export async function clearSummaryCacheInDb(): Promise<void> {
    const db = await getDatabase();
    await db.execute('DELETE FROM summary_cache');
}

export async function countSummaryCacheEntries(): Promise<number> {
    const db = await getDatabase();
    const rows = await db.select<CountRow>('SELECT COUNT(*) AS count FROM summary_cache');
    return Number(rows[0]?.count ?? 0);
}
