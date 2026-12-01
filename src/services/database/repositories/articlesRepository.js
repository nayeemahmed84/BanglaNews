import { getDatabase } from '../index.js';
import { serializePayload, parsePayload } from '../payload.js';
import { compareByPubDateDesc, getValidTimestamp, mergePublicationDate } from '../../../utils/dateUtils.js';

export const DEFAULT_FEED_FRESHNESS_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_RETENTION_DAYS = 7;
export const DEFAULT_PRUNE_BATCH_SIZE = 200;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Converts a JS article object into SQLite column values + versioned payload_json
 * without dropping app-specific fields (revisions, isNew, sourceColor, sentiment, etc.).
 */
function articleToRow(article, now) {
    const id = String(article.id);
    const pubDate =
        article.pubDate instanceof Date
            ? article.pubDate.toISOString()
            : typeof article.pubDate === 'string'
                ? article.pubDate
                : null;
    const isDateUnknown = article.isDateUnknown ? 1 : 0;
    const cachedAt = typeof article.cachedAt === 'number' ? article.cachedAt : now;
    const fetchedAt = typeof article.fetchedAt === 'number' ? article.fetchedAt : cachedAt;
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
function rowToArticle(row) {
    const payload = parsePayload(row.payload_json, { fallback: {} });
    // Strip internal payload version tag before returning to features
    const rest = { ...payload };
    delete rest._v;

    return {
        ...rest,
        id: row.id,
        link: row.link ?? rest.link ?? '',
        sourceId: row.source_id ?? rest.sourceId ?? '',
        source: row.source ?? rest.source ?? '',
        title: row.title ?? rest.title ?? '',
        content: row.content ?? rest.content ?? '',
        shortContent: row.short_content ?? rest.shortContent ?? '',
        category: row.category ?? rest.category ?? '',
        pubDate: row.pub_date ?? rest.pubDate ?? null,
        isDateUnknown: Boolean(row.is_date_unknown),
        image: row.image_url ?? rest.image ?? null,
        cachedAt: row.cached_at ?? rest.cachedAt ?? null,
    };
}

/**
 * Loads fresh cached articles for startup / offline feed hydration.
 * Keeps articles whose publication date is within `maxAgeMs` (24h by default),
 * or for date-unknown items whose `cachedAt` is within `maxAgeMs`.
 * Marks hydrated items `isCached: true` and `isNew: false`, sorted with `compareByPubDateDesc`.
 */
export async function getFreshCachedArticles({
    maxAgeMs = DEFAULT_FEED_FRESHNESS_MS,
    now = Date.now(),
} = {}) {
    const db = await getDatabase();
    const rows = await db.select(
        `SELECT id, link, source_id, source, title, content, short_content,
                category, pub_date, is_date_unknown, image_url, cached_at,
                fetched_at, last_seen_at, payload_json
         FROM articles`
    );

    const cutoffMs = now - maxAgeMs;
    const fresh = [];

    for (const row of rows) {
        const article = rowToArticle(row);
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
    articles,
    {
        now = Date.now(),
        pruneStale = true,
        retentionDays = DEFAULT_RETENTION_DAYS,
    } = {}
) {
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
            await tx.execute(
                `DELETE FROM articles
                 WHERE id IN (
                   SELECT id FROM articles
                   WHERE last_seen_at < ?
                     AND id NOT IN (SELECT article_id FROM bookmarks)
                     AND id NOT IN (SELECT article_id FROM offline_articles)
                     AND id NOT IN (SELECT article_id FROM reading_history)
                   ORDER BY last_seen_at ASC
                   LIMIT ?
                 )`,
                [cutoff, DEFAULT_PRUNE_BATCH_SIZE]
            );
        }
    });
}

/**
 * Updates a single article's scraped image URL without rewriting the entire feed.
 */
export async function updateArticleImage(articleId, imageUrl) {
    if (!articleId) return false;
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const rows = await tx.select(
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
export async function updateArticleFullContent(articleId, { content, contentHtml, image } = {}) {
    if (!articleId) return false;
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const rows = await tx.select(
            'SELECT content, image_url, payload_json FROM articles WHERE id = ?',
            [String(articleId)]
        );
        if (!rows.length) return false;

        const row = rows[0];
        const payload = parsePayload(row.payload_json, { fallback: {} });
        const nextContent = content && content.length > (row.content?.length || 0) ? content : (row.content || content || '');
        const nextImage = row.image_url || image || payload.image || null;
        const nextPayload = {
            ...payload,
            content: nextContent,
            contentHtml: contentHtml || payload.contentHtml || null,
            image: nextImage,
        };

        await tx.execute(
            'UPDATE articles SET content = ?, image_url = ?, payload_json = ? WHERE id = ?',
            [nextContent, nextImage, serializePayload(nextPayload), String(articleId)]
        );
        return true;
    });
}

/**
 * Marks a single cached article as opened/cached without rewriting the entire feed.
 */
export async function markArticleOpened(articleId) {
    if (!articleId) return false;
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const rows = await tx.select(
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
export async function markArticlesOpened(articleIds) {
    const ids = Array.from(
        new Set(
            (Array.isArray(articleIds) ? articleIds : [])
                .filter((id) => id !== null && id !== undefined && String(id).length > 0)
                .map((id) => String(id))
        )
    );
    if (ids.length === 0) return 0;

    const db = await getDatabase();
    return db.transaction(async (tx) => {
        let updated = 0;
        for (const id of ids) {
            const rows = await tx.select(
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
export async function clearNewsCache() {
    const db = await getDatabase();
    await db.execute('DELETE FROM articles');
}

export async function getArticleById(articleId) {
    const db = await getDatabase();
    const rows = await db.select(
        `SELECT id, link, source_id, source, title, content, short_content,
                category, pub_date, is_date_unknown, image_url, cached_at,
                fetched_at, last_seen_at, payload_json
         FROM articles WHERE id = ?`,
        [String(articleId)]
    );
    return rows.length ? rowToArticle(rows[0]) : null;
}

export async function countCachedArticles() {
    const db = await getDatabase();
    const rows = await db.select('SELECT COUNT(*) AS count FROM articles');
    return Number(rows[0]?.count ?? 0);
}

/**
 * Deletes one bounded batch of stale unreferenced articles older than `retentionDays` (default 15 days).
 * Never deletes articles referenced by bookmarks, offline_articles, or reading_history.
 */
export async function pruneOldArticles({
    now = Date.now(),
    retentionDays = DEFAULT_RETENTION_DAYS,
    batchSize = DEFAULT_PRUNE_BATCH_SIZE,
} = {}) {
    if (retentionDays <= 0 || batchSize <= 0) {
        return { deletedCount: 0, hasMore: false };
    }

    const db = await getDatabase();
    const cutoff = now - retentionDays * MS_PER_DAY;

    const result = await db.execute(
        `DELETE FROM articles
         WHERE id IN (
           SELECT id FROM articles
           WHERE last_seen_at < ?
             AND id NOT IN (SELECT article_id FROM bookmarks)
             AND id NOT IN (SELECT article_id FROM offline_articles)
             AND id NOT IN (SELECT article_id FROM reading_history)
           ORDER BY last_seen_at ASC
           LIMIT ?
         )`,
        [cutoff, batchSize]
    );

    const deletedCount = Number(result?.rowsAffected ?? 0);
    return {
        deletedCount,
        hasMore: deletedCount >= batchSize,
    };
}

/**
 * Gradually prunes articles older than 15 days in small deferred batches after app launch
 * so startup stays responsive and the SQLite database stays bounded.
 * Returns a cancel() callback for unmount cleanup.
 */
export function scheduleGradualArticlePruning({
    retentionDays = DEFAULT_RETENTION_DAYS,
    batchSize = DEFAULT_PRUNE_BATCH_SIZE,
    initialDelayMs = 2500,
    batchIntervalMs = 1500,
    maxBatches = 10,
} = {}) {
    let cancelled = false;
    let timerId = null;
    let batchesRun = 0;

    const runStep = async () => {
        if (cancelled || batchesRun >= maxBatches) return;
        batchesRun += 1;
        try {
            const { hasMore } = await pruneOldArticles({ retentionDays, batchSize });
            if (!cancelled && hasMore && batchesRun < maxBatches) {
                timerId = setTimeout(runStep, batchIntervalMs);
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
export function mergeFetchedArticles(
    prevNews,
    fetchedItems,
    { readIds = new Set(), isAutoRefresh = false, now = Date.now() } = {}
) {
    const prevMap = new Map();
    if (Array.isArray(prevNews)) {
        for (const item of prevNews) {
            if (item?.id) prevMap.set(item.id, item);
        }
    }

    const mergedData = (Array.isArray(fetchedItems) ? fetchedItems : []).map((item) => {
        const existing = prevMap.get(item.id);
        const wasRead = readIds.has(item.id);

        let itemIsNew;
        let isUpdated = false;
        const revisions = Array.isArray(existing?.revisions) ? [...existing.revisions] : [];

        if (existing) {
            const contentChanged = item.content !== existing.content;
            const titleChanged = item.title !== existing.title;

            if (contentChanged || titleChanged) {
                isUpdated = true;
                const lastRevision = revisions[revisions.length - 1];
                if (!lastRevision || lastRevision.content !== item.content) {
                    revisions.push({
                        title: existing.title,
                        content: existing.content,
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
            itemIsNew = existing ? existing.isNew : true;
        } else {
            itemIsNew = existing ? (existing.isNew && !wasRead) : !wasRead;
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
