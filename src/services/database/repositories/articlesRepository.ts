import { getDatabase } from '../index.js';
import { serializePayload, parsePayload } from '../payload.js';
import { compareByPubDateDesc, getValidTimestamp, MAX_AGE_DAYS, mergePublicationDate } from '../../../utils/dateUtils.js';
import { isUnscrapableMediaArticle } from '../../../utils/mediaArticleFilter.js';
import { pruneOldSummaries } from './summaryCacheRepository.js';
import { pruneExpiredImageCache } from './imageCacheRepository.js';
import { pruneOldFeedHttpCache } from './scraperProfileRepository.js';
import { pruneOrphanedArticleEmbeddings, pruneExpiredAiCache } from './aiRepository.js';
import { getPreference, setPreference, PREFERENCE_KEYS } from './preferencesRepository.js';
import type { ArticleRevision, NewsArticle } from '../../../types/index.js';
import type { DatabaseTransaction, SqlParam } from '../types.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const DEFAULT_RETENTION_DAYS = MAX_AGE_DAYS; // 3 days
export const DEFAULT_FEED_FRESHNESS_MS = DEFAULT_RETENTION_DAYS * MS_PER_DAY; // 3 days
export const DEFAULT_PRUNE_BATCH_SIZE = 200;
export const VACUUM_MIN_FREELIST_PAGES = 512; // ~2 MB at default 4 KB SQLite page size
export const VACUUM_MIN_FREELIST_RATIO = 0.2;
export const VACUUM_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export type ArticleInput = Pick<NewsArticle, 'id'> & Partial<NewsArticle>;

interface ArticleRow {
    id: string;
    link: string | null;
    source_id: string | null;
    source: string | null;
    title: string | null;
    content: string | null;
    short_content: string | null;
    category: string | null;
    pub_date: string | null;
    is_date_unknown: number | boolean | null;
    image_url: string | null;
    cached_at: number | null;
    fetched_at: number | null;
    last_seen_at: number | null;
    payload_json: string | null;
    [key: string]: unknown;
}

interface PayloadOnlyRow {
    payload_json: string | null;
    [key: string]: unknown;
}

interface FullContentRow {
    content: string | null;
    image_url: string | null;
    pub_date: string | null;
    is_date_unknown: number | boolean | null;
    payload_json: string | null;
    [key: string]: unknown;
}

interface CountRow {
    count: number;
    [key: string]: unknown;
}

export interface UpsertArticlesOptions {
    now?: number;
    pruneStale?: boolean;
    retentionDays?: number;
}

export interface FullContentUpdate {
    content?: string;
    contentHtml?: string | null;
    image?: string | null;
    pubDate?: string | null;
}

export interface PruneArticlesOptions {
    now?: number;
    retentionDays?: number;
    batchSize?: number;
}

export interface PruneArticlesResult {
    deletedCount: number;
    hasMore: boolean;
}

export interface GradualPruneOptions {
    retentionDays?: number;
    batchSize?: number;
    initialDelayMs?: number;
    batchIntervalMs?: number;
    maxBatches?: number;
    onCycleComplete?: () => void;
}

export interface MergeFetchedArticlesOptions {
    readIds?: ReadonlySet<string>;
    isAutoRefresh?: boolean;
    now?: number;
}

/**
 * Converts a JS article object into SQLite column values + versioned payload_json
 * without dropping app-specific fields (revisions, isNew, sourceColor, sentiment, etc.).
 */
function articleToRow(article: ArticleInput, now: number): SqlParam[] {
    const id = String(article.id);
    const pubDate =
        article.pubDate instanceof Date
            ? article.pubDate.toISOString()
            : typeof article.pubDate === 'string'
                ? article.pubDate
                : null;
    const isDateUnknown = article.isDateUnknown ? 1 : 0;
    const cachedAt = typeof article.cachedAt === 'number' && Number.isFinite(article.cachedAt) ? article.cachedAt : now;
    const fetchedAt = typeof article.fetchedAt === 'number' && Number.isFinite(article.fetchedAt) ? article.fetchedAt : cachedAt;
    const lastSeenAt = now;

    const payload = {
        ...article,
        id,
        pubDate,
        isDateUnknown: Boolean(isDateUnknown),
        cachedAt,
    };

    return [
        id,
        article.link ?? null,
        article.sourceId ?? null,
        article.source ?? null,
        String(article.title || ''),
        article.content ?? null,
        article.shortContent ?? null,
        article.category ?? null,
        pubDate,
        isDateUnknown,
        article.image ?? null,
        cachedAt,
        fetchedAt,
        lastSeenAt,
        serializePayload(payload),
    ];
}

/**
 * Hydrates a JS article object from a SQLite `articles` row, merging indexed columns
 * over the versioned payload_json so indexed updates are always authoritative.
 */
function rowToArticle(row: ArticleRow): NewsArticle {
    const payload = parsePayload(row.payload_json, { fallback: {} });
    // Strip internal payload version tag before returning to features
    const rest: Record<string, unknown> = { ...payload };
    delete rest._v;

    return {
        ...rest,
        id: row.id,
        link: (row.link ?? (rest.link as string | undefined) ?? ''),
        sourceId: (row.source_id ?? (rest.sourceId as string | undefined) ?? ''),
        source: (row.source ?? (rest.source as string | undefined) ?? ''),
        title: (row.title ?? (rest.title as string | undefined) ?? ''),
        content: (row.content ?? (rest.content as string | undefined) ?? ''),
        shortContent: (row.short_content ?? (rest.shortContent as string | undefined) ?? ''),
        category: (row.category ?? (rest.category as string | undefined) ?? ''),
        pubDate: (row.pub_date ?? (rest.pubDate as string | Date | null | undefined) ?? null),
        isDateUnknown: Boolean(row.is_date_unknown),
        image: (row.image_url ?? (rest.image as string | null | undefined) ?? null),
        cachedAt: (row.cached_at ?? (rest.cachedAt as number | undefined) ?? undefined),
    };
}

interface StaleCandidateRow {
    id: string;
    pub_date: string | null;
    is_date_unknown: number | boolean | null;
    cached_at: number | null;
    last_seen_at: number | null;
    [key: string]: unknown;
}

/**
 * Deletes up to `batchSize` articles older than `cutoff` ms
 * (checking both publication date and last_seen_at / cached_at)
 * while protecting bookmarked and offline-saved articles.
 * Lightweight `reading_history` metadata is kept separately and is not deleted.
 */
async function deleteStaleArticlesBatch(
    executor: Pick<DatabaseTransaction, 'select' | 'execute'>,
    cutoff: number,
    batchSize: number
): Promise<PruneArticlesResult> {
    const candidates = await executor.select<StaleCandidateRow>(
        `SELECT id, pub_date, is_date_unknown, cached_at, last_seen_at
         FROM articles
         WHERE id NOT IN (SELECT article_id FROM bookmarks)
           AND id NOT IN (SELECT article_id FROM offline_articles)`
    );

    const stale: { id: string; sortTs: number }[] = [];
    for (const row of candidates) {
        const pubTs = getValidTimestamp({
            pubDate: row.pub_date,
            isDateUnknown: Boolean(row.is_date_unknown),
        });
        const lastSeenTs = typeof row.last_seen_at === 'number' && Number.isFinite(row.last_seen_at)
            ? row.last_seen_at
            : null;
        const cachedTs = typeof row.cached_at === 'number' && Number.isFinite(row.cached_at)
            ? row.cached_at
            : null;

        const isStale =
            (pubTs !== null && pubTs < cutoff) ||
            (lastSeenTs !== null && lastSeenTs < cutoff) ||
            (pubTs === null && cachedTs !== null && cachedTs < cutoff);

        if (isStale) {
            const sortTs = Math.min(
                pubTs ?? Infinity,
                lastSeenTs ?? Infinity,
                cachedTs ?? Infinity
            );
            stale.push({ id: row.id, sortTs });
        }
    }

    if (stale.length === 0) {
        return { deletedCount: 0, hasMore: false };
    }

    stale.sort((a, b) => a.sortTs - b.sortTs || a.id.localeCompare(b.id));
    const batch = stale.slice(0, batchSize);
    const hasMore = stale.length > batch.length;

    const placeholders = batch.map(() => '?').join(', ');
    const result = await executor.execute(
        `DELETE FROM articles WHERE id IN (${placeholders})`,
        batch.map((item) => item.id)
    );

    const deletedCount = Number(result?.rowsAffected ?? batch.length);
    return {
        deletedCount,
        hasMore: hasMore || deletedCount >= batchSize,
    };
}

/**
 * Loads fresh cached articles for startup / offline feed hydration.
 * Keeps articles whose publication date is within `maxAgeMs` (3 days by default),
 * or for date-unknown items whose `cachedAt` is within `maxAgeMs`.
 * Marks hydrated items `isCached: true` and `isNew: false`, sorted with `compareByPubDateDesc`.
 */
export async function getFreshCachedArticles({
    maxAgeMs = DEFAULT_FEED_FRESHNESS_MS,
    now = Date.now(),
}: { maxAgeMs?: number; now?: number } = {}): Promise<NewsArticle[]> {
    const db = await getDatabase();
    const rows = await db.select<ArticleRow>(
        `SELECT id, link, source_id, source, title, content, short_content,
                category, pub_date, is_date_unknown, image_url, cached_at,
                fetched_at, last_seen_at, payload_json
         FROM articles`
    );

    const cutoffMs = now - maxAgeMs;
    const fresh: NewsArticle[] = [];

    for (const row of rows) {
        const article = rowToArticle(row);
        if (isUnscrapableMediaArticle(article)) continue;
        const ts = getValidTimestamp(article);
        const isFresh =
            ts !== null
                ? ts > cutoffMs
                : typeof article.cachedAt === 'number' && article.cachedAt > cutoffMs;

        if (isFresh) {
            fresh.push({
                ...article,
                isCached: true,
                isNew: false,
            });
        }
    }

    fresh.sort(compareByPubDateDesc);
    return fresh;
}

/**
 * Upserts a batch of merged articles in a single transaction, then runs bounded
 * retention cleanup for stale unbookmarked/non-offline/non-history articles.
 */
export async function upsertArticles(
    articles: readonly (ArticleInput | null | undefined)[] | null | undefined,
    {
        now = Date.now(),
        pruneStale = true,
        retentionDays = DEFAULT_RETENTION_DAYS,
    }: UpsertArticlesOptions = {}
): Promise<void> {
    const db = await getDatabase();
    const list = Array.isArray(articles) ? articles : [];

    await db.transaction(async (tx) => {
        for (const article of list) {
            if (!article || !article.id) continue;
            const params = articleToRow(article, now);
            await tx.execute(
                `INSERT INTO articles (
                    id, link, source_id, source, title, content, short_content,
                    category, pub_date, is_date_unknown, image_url, cached_at,
                    fetched_at, last_seen_at, payload_json
                 )
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    link = excluded.link,
                    source_id = excluded.source_id,
                    source = excluded.source,
                    title = excluded.title,
                    content = excluded.content,
                    short_content = excluded.short_content,
                    category = excluded.category,
                    pub_date = excluded.pub_date,
                    is_date_unknown = excluded.is_date_unknown,
                    image_url = excluded.image_url,
                    cached_at = excluded.cached_at,
                    last_seen_at = excluded.last_seen_at,
                    payload_json = excluded.payload_json`,
                params
            );
        }

        if (pruneStale && retentionDays > 0) {
            const cutoff = now - retentionDays * MS_PER_DAY;
            await deleteStaleArticlesBatch(tx, cutoff, DEFAULT_PRUNE_BATCH_SIZE);
        }
    });
}

/**
 * Updates a single article's scraped image URL without rewriting the entire feed.
 */
export async function updateArticleImage(
    articleId: string | null | undefined,
    imageUrl: string | null | undefined
): Promise<boolean> {
    if (!articleId) return false;
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const rows = await tx.select<PayloadOnlyRow>(
            'SELECT payload_json FROM articles WHERE id = ?',
            [String(articleId)]
        );
        if (!rows.length) return false;

        const payload = parsePayload(rows[0].payload_json, { fallback: {} });
        const nextPayload = { ...payload, image: imageUrl ?? null };

        await tx.execute(
            'UPDATE articles SET image_url = ?, payload_json = ? WHERE id = ?',
            [imageUrl ?? null, serializePayload(nextPayload), String(articleId)]
        );
        return true;
    });
}

/**
 * Persists scraped full article text and sanitized HTML into the cached `articles` row
 * so reopening the article is instant and works offline.
 */
export async function updateArticleFullContent(
    articleId: string | null | undefined,
    { content, contentHtml, image, pubDate }: FullContentUpdate = {}
): Promise<boolean> {
    if (!articleId) return false;
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const rows = await tx.select<FullContentRow>(
            'SELECT content, image_url, pub_date, is_date_unknown, payload_json FROM articles WHERE id = ?',
            [String(articleId)]
        );
        if (!rows.length) return false;

        const row = rows[0];
        const payload = parsePayload<Record<string, unknown>>(row.payload_json, { fallback: {} });
        const nextContent =
            content && content.length > (row.content?.length || 0)
                ? content
                : (row.content || content || '');
        const nextImage =
            row.image_url || image || (typeof payload.image === 'string' ? payload.image : null) || null;
        const wasUnknownDate = Boolean(row.is_date_unknown) || !row.pub_date;
        const hasValidBackfillDate = Boolean(pubDate && getValidTimestamp(pubDate) !== null);
        const nextPubDate = wasUnknownDate && hasValidBackfillDate ? pubDate! : (row.pub_date || null);
        const nextIsDateUnknown = wasUnknownDate && hasValidBackfillDate ? false : Boolean(row.is_date_unknown);
        const nextPayload = {
            ...payload,
            content: nextContent,
            contentHtml: contentHtml || payload.contentHtml || null,
            image: nextImage,
            pubDate: nextPubDate,
            isDateUnknown: nextIsDateUnknown,
        };

        await tx.execute(
            'UPDATE articles SET content = ?, image_url = ?, pub_date = ?, is_date_unknown = ?, payload_json = ? WHERE id = ?',
            [nextContent, nextImage, nextPubDate, nextIsDateUnknown ? 1 : 0, serializePayload(nextPayload), String(articleId)]
        );
        return true;
    });
}

/**
 * Marks a single cached article as opened/cached without rewriting the entire feed.
 */
export async function markArticleOpened(articleId: string | null | undefined): Promise<boolean> {
    if (!articleId) return false;
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const rows = await tx.select<PayloadOnlyRow>(
            'SELECT payload_json FROM articles WHERE id = ?',
            [String(articleId)]
        );
        if (!rows.length) return false;

        const payload = parsePayload(rows[0].payload_json, { fallback: {} });
        const nextPayload = {
            ...payload,
            isNew: false,
            isCached: true,
            isRead: true,
        };

        await tx.execute(
            'UPDATE articles SET payload_json = ? WHERE id = ?',
            [serializePayload(nextPayload), String(articleId)]
        );
        return true;
    });
}

/**
 * Marks multiple cached articles as opened/read in a single transaction.
 */
export async function markArticlesOpened(
    articleIds: readonly (string | null | undefined)[] | null | undefined
): Promise<number> {
    const ids = Array.from(
        new Set(
            (Array.isArray(articleIds) ? articleIds : [])
                .filter((id): id is string => id !== null && id !== undefined && String(id).length > 0)
                .map((id) => String(id))
        )
    );
    if (ids.length === 0) return 0;

    const db = await getDatabase();
    return db.transaction(async (tx) => {
        let updated = 0;
        for (const id of ids) {
            const rows = await tx.select<PayloadOnlyRow>(
                'SELECT payload_json FROM articles WHERE id = ?',
                [id]
            );
            if (!rows.length) continue;

            const payload = parsePayload(rows[0].payload_json, { fallback: {} });
            const nextPayload = {
                ...payload,
                isNew: false,
                isCached: true,
                isRead: true,
            };

            await tx.execute(
                'UPDATE articles SET payload_json = ? WHERE id = ?',
                [serializePayload(nextPayload), id]
            );
            updated++;
        }
        return updated;
    });
}

/**
 * Deletes only rebuildable feed rows in `articles`.
 * Never touches bookmarks, reading history, offline saves, preferences, or derived caches.
 */
export async function clearNewsCache(): Promise<void> {
    const db = await getDatabase();
    await db.execute('DELETE FROM articles');
}

export async function getArticleById(articleId: string): Promise<NewsArticle | null> {
    const db = await getDatabase();
    const rows = await db.select<ArticleRow>(
        `SELECT id, link, source_id, source, title, content, short_content,
                category, pub_date, is_date_unknown, image_url, cached_at,
                fetched_at, last_seen_at, payload_json
         FROM articles WHERE id = ?`,
        [String(articleId)]
    );
    return rows.length ? rowToArticle(rows[0]) : null;
}

export async function countCachedArticles(): Promise<number> {
    const db = await getDatabase();
    const rows = await db.select<CountRow>('SELECT COUNT(*) AS count FROM articles');
    return Number(rows[0]?.count ?? 0);
}

/**
 * Deletes one bounded batch of stale articles older than `retentionDays` (default 3 days).
 * Checks both publication date (`pub_date`) and cache timestamps (`last_seen_at` / `cached_at`).
 * Never deletes articles referenced by bookmarks or offline_articles.
 * Reading history rows live in `reading_history` independently and stay intact for stats/read state.
 */
export async function pruneOldArticles({
    now = Date.now(),
    retentionDays = DEFAULT_RETENTION_DAYS,
    batchSize = DEFAULT_PRUNE_BATCH_SIZE,
}: PruneArticlesOptions = {}): Promise<PruneArticlesResult> {
    if (retentionDays <= 0 || batchSize <= 0) {
        return { deletedCount: 0, hasMore: false };
    }

    const db = await getDatabase();
    const cutoff = now - retentionDays * MS_PER_DAY;
    return deleteStaleArticlesBatch(db, cutoff, batchSize);
}

export interface PruneCachesResult {
    summariesDeleted: number;
    imagesDeleted: number;
    feedHttpDeleted: number;
    embeddingsDeleted: number;
    aiCacheDeleted: number;
}

/**
 * Prunes entries older than `retentionDays` (default 3 days) or orphaned from `articles`
 * across secondary SQLite caches (`summary_cache`, `image_cache`, `feed_http_cache`,
 * `article_embeddings`, and `ai_cache`).
 */
export async function pruneExpiredCaches({
    now = Date.now(),
    retentionDays = DEFAULT_RETENTION_DAYS,
}: { now?: number; retentionDays?: number } = {}): Promise<PruneCachesResult> {
    const [summariesDeleted, imagesDeleted, feedHttpDeleted, embeddingsDeleted, aiCacheDeleted] = await Promise.all([
        pruneOldSummaries({ now, retentionDays }).catch(() => 0),
        pruneExpiredImageCache({ now, retentionDays }).catch(() => 0),
        pruneOldFeedHttpCache({ now, retentionDays }).catch(() => 0),
        pruneOrphanedArticleEmbeddings().catch(() => 0),
        pruneExpiredAiCache({ now }).catch(() => 0),
    ]);
    return { summariesDeleted, imagesDeleted, feedHttpDeleted, embeddingsDeleted, aiCacheDeleted };
}

/**
 * Reclaims free SQLite pages on disk via `VACUUM` when enough pages are free
 * and at least `cooldownMs` (default 24 h) has elapsed since the previous vacuum.
 * Runs outside any transaction; never throws on failure.
 */
export async function maybeVacuumDatabase({
    now = Date.now(),
    minFreelistPages = VACUUM_MIN_FREELIST_PAGES,
    minFreelistRatio = VACUUM_MIN_FREELIST_RATIO,
    cooldownMs = VACUUM_COOLDOWN_MS,
    force = false,
}: {
    now?: number;
    minFreelistPages?: number;
    minFreelistRatio?: number;
    cooldownMs?: number;
    force?: boolean;
} = {}): Promise<boolean> {
    try {
        const db = await getDatabase();
        if (!force && cooldownMs > 0) {
            const lastVacuum = await getPreference<number | null>(PREFERENCE_KEYS.LAST_DB_VACUUM_AT, null).catch(() => null);
            if (typeof lastVacuum === 'number' && Number.isFinite(lastVacuum) && now - lastVacuum < cooldownMs) {
                return false;
            }
        }

        if (!force) {
            const [freeRows, pageRows] = await Promise.all([
                db.select<{ freelist_count?: number }>('PRAGMA freelist_count'),
                db.select<{ page_count?: number }>('PRAGMA page_count'),
            ]);
            const freelistCount = Number(freeRows[0]?.freelist_count ?? 0);
            const pageCount = Math.max(1, Number(pageRows[0]?.page_count ?? 0));
            const ratio = freelistCount / pageCount;
            if (freelistCount <= 0 || (freelistCount < minFreelistPages && ratio < minFreelistRatio)) {
                return false;
            }
        }

        await db.execute('VACUUM');
        await setPreference(PREFERENCE_KEYS.LAST_DB_VACUUM_AT, now).catch(() => {});
        return true;
    } catch (err) {
        console.warn('Database VACUUM skipped:', err);
        return false;
    }
}

/**
 * Gradually prunes articles and secondary caches older than `retentionDays` in small deferred batches
 * after app launch so startup stays responsive and the SQLite database stays bounded.
 * Returns a cancel() callback for unmount cleanup.
 */
export function scheduleGradualArticlePruning({
    retentionDays = DEFAULT_RETENTION_DAYS,
    batchSize = DEFAULT_PRUNE_BATCH_SIZE,
    initialDelayMs = 2500,
    batchIntervalMs = 1500,
    maxBatches = 10,
    onCycleComplete,
}: GradualPruneOptions = {}): () => void {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let batchesRun = 0;
    let totalDeleted = 0;

    const runStep = async () => {
        if (cancelled || batchesRun >= maxBatches) return;
        batchesRun += 1;
        try {
            const { deletedCount, hasMore } = await pruneOldArticles({ retentionDays, batchSize });
            totalDeleted += deletedCount;
            if (!cancelled && hasMore && batchesRun < maxBatches) {
                timerId = setTimeout(runStep, batchIntervalMs);
            } else if (!cancelled) {
                await pruneExpiredCaches({ retentionDays });
                if (!cancelled && totalDeleted > 0) {
                    await maybeVacuumDatabase();
                }
                onCycleComplete?.();
            }
        } catch (err) {
            console.warn('Gradual article pruning batch failed:', err);
        }
    };

    timerId = setTimeout(runStep, initialDelayMs);

    return () => {
        cancelled = true;
        if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
        }
    };
}

/**
 * Pure merge helper preserving stable IDs, publication-date merge, existing image,
 * revision creation, read state, `isNew` semantics, and `compareByPubDateDesc` ordering.
 */
export function mergeFetchedArticles<T extends ArticleInput>(
    prevNews: readonly ArticleInput[] | null | undefined,
    fetchedItems: readonly T[] | null | undefined,
    { readIds = new Set<string>(), isAutoRefresh = false, now = Date.now() }: MergeFetchedArticlesOptions = {}
): (T & {
    image: string | null | undefined;
    pubDate: Date | string | null;
    isDateUnknown: boolean;
    cachedAt: number;
    isNew: boolean;
    isCached: boolean;
    isUpdated: boolean;
    revisions: ArticleRevision[];
    isRead: boolean;
})[] {
    const prevMap = new Map<string, ArticleInput>();
    if (Array.isArray(prevNews)) {
        for (const item of prevNews) {
            if (item?.id) prevMap.set(item.id, item);
        }
    }

    const mergedData = (Array.isArray(fetchedItems) ? fetchedItems : []).map((item) => {
        const existing = prevMap.get(item.id);
        const wasRead = readIds.has(item.id);

        let itemIsNew: boolean;
        let isUpdated = false;
        const revisions: ArticleRevision[] = Array.isArray(existing?.revisions) ? [...existing.revisions] : [];

        if (existing) {
            const contentChanged = item.content !== existing.content;
            const titleChanged = item.title !== existing.title;

            if (contentChanged || titleChanged) {
                isUpdated = true;
                const lastRevision = revisions[revisions.length - 1];
                if (!lastRevision || lastRevision.content !== item.content) {
                    revisions.push({
                        title: existing.title ?? '',
                        content: existing.content ?? '',
                        updatedAt: now,
                    });
                }
            }
        }

        const mergedDate = mergePublicationDate(existing, item);
        const hasKnownDate = !mergedDate.isDateUnknown;

        if (!hasKnownDate) {
            itemIsNew = false;
        } else if (isAutoRefresh) {
            itemIsNew = existing ? Boolean(existing.isNew) : true;
        } else {
            itemIsNew = existing ? Boolean(existing.isNew) && !wasRead : !wasRead;
        }

        return {
            ...item,
            image: existing?.image || item.image,
            pubDate: mergedDate.pubDate,
            isDateUnknown: mergedDate.isDateUnknown,
            cachedAt: existing?.cachedAt || now,
            isNew: itemIsNew,
            isCached: Boolean(existing),
            isUpdated,
            revisions,
            isRead: wasRead,
        };
    });

    mergedData.sort(compareByPubDateDesc);
    return mergedData;
}
