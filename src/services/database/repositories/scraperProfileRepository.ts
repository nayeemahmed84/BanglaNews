import { getDatabase } from '../index.js';
import { MAX_AGE_DAYS } from '../../../utils/dateUtils.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface DomainScraperProfile {
    hostname: string;
    preferredStrategy: string | null;
    preferredSelector: string | null;
    requiresWebview: boolean;
    successCount: number;
    failureCount: number;
    lastSuccessAt: number | null;
    updatedAt: number;
}

export interface FeedHttpCacheEntry {
    url: string;
    etag: string | null;
    lastModified: string | null;
    updatedAt: number;
}

interface DomainProfileRow {
    hostname: string;
    preferred_strategy: string | null;
    preferred_selector: string | null;
    requires_webview: number;
    success_count: number;
    failure_count: number;
    last_success_at: number | null;
    updated_at: number;
    [key: string]: unknown;
}

interface FeedHttpCacheRow {
    url: string;
    etag: string | null;
    last_modified: string | null;
    updated_at: number;
    [key: string]: unknown;
}

const GENERIC_CONTAINER_SELECTORS = new Set([
    'main',
    'body',
    'html',
    'article',
    'section',
    'div',
    '[role="main"]',
    '#main',
    '.main',
    '.content',
    '.container',
    '.wrapper',
]);

/**
 * Broad page/layout wrappers can contain multiple infinite-scroll or "more article"
 * blocks (e.g. Kaler Kantho's `<main>` holding 4 unrelated `<article>` items).
 * Never persist or prioritize them as a domain's `preferred_selector`.
 */
export function isGenericContainerSelector(selector: string | null | undefined): boolean {
    if (!selector) return true;
    const normalized = selector.trim().toLowerCase().replace(/\s+/g, ' ');
    return !normalized || GENERIC_CONTAINER_SELECTORS.has(normalized);
}

export function normalizeHostname(urlOrHost: string | null | undefined): string {
    if (!urlOrHost) return '';
    try {
        const parsed = urlOrHost.includes('://') ? new URL(urlOrHost) : new URL(`https://${urlOrHost}`);
        return parsed.hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
        return String(urlOrHost).replace(/^www\./i, '').trim().toLowerCase();
    }
}

export async function getDomainScraperProfile(
    urlOrHost: string
): Promise<DomainScraperProfile | null> {
    const hostname = normalizeHostname(urlOrHost);
    if (!hostname) return null;

    try {
        const db = await getDatabase();
        const rows = await db.select<DomainProfileRow>(
            `SELECT hostname, preferred_strategy, preferred_selector, requires_webview,
                    success_count, failure_count, last_success_at, updated_at
             FROM domain_scraper_profiles
             WHERE hostname = ?`,
            [hostname]
        );
        const row = rows[0];
        if (!row) return null;
        return {
            hostname: row.hostname,
            preferredStrategy: row.preferred_strategy ?? null,
            preferredSelector: isGenericContainerSelector(row.preferred_selector)
                ? null
                : (row.preferred_selector ?? null),
            requiresWebview: Boolean(row.requires_webview),
            successCount: Number(row.success_count) || 0,
            failureCount: Number(row.failure_count) || 0,
            lastSuccessAt: row.last_success_at ?? null,
            updatedAt: Number(row.updated_at) || 0,
        };
    } catch {
        return null;
    }
}

export async function recordDomainScraperOutcome(
    urlOrHost: string,
    outcome: {
        success: boolean;
        strategy?: string | null;
        selector?: string | null;
        usedWebview?: boolean;
    }
): Promise<void> {
    const hostname = normalizeHostname(urlOrHost);
    if (!hostname) return;

    const now = Date.now();
    try {
        const db = await getDatabase();
        await db.transaction(async (tx) => {
            const existingRows = await tx.select<DomainProfileRow>(
                `SELECT hostname, preferred_strategy, preferred_selector, requires_webview,
                        success_count, failure_count, last_success_at, updated_at
                 FROM domain_scraper_profiles
                 WHERE hostname = ?`,
                [hostname]
            );
            const existing = existingRows[0];

            const nextSuccessCount = (Number(existing?.success_count) || 0) + (outcome.success ? 1 : 0);
            const nextFailureCount = outcome.success ? 0 : (Number(existing?.failure_count) || 0) + 1;

            // If a previously working strategy fails 3+ times in a row, clear it so the scraper re-learns
            const shouldResetPreference = !outcome.success && nextFailureCount >= 3;
            const preferredStrategy = shouldResetPreference
                ? null
                : (outcome.success && outcome.strategy ? outcome.strategy : existing?.preferred_strategy ?? null);
            const sanitizedOutcomeSelector =
                outcome.success && outcome.selector && !isGenericContainerSelector(outcome.selector)
                    ? outcome.selector.trim()
                    : null;
            const existingPreferredSelector = isGenericContainerSelector(existing?.preferred_selector)
                ? null
                : (existing?.preferred_selector ?? null);
            const preferredSelector = shouldResetPreference
                ? null
                : (sanitizedOutcomeSelector ?? existingPreferredSelector);
            const requiresWebview = shouldResetPreference
                ? 0
                : (outcome.success && typeof outcome.usedWebview === 'boolean'
                    ? (outcome.usedWebview ? 1 : 0)
                    : (existing?.requires_webview ?? 0));
            const lastSuccessAt = outcome.success ? now : (existing?.last_success_at ?? null);

            await tx.execute(
                `INSERT INTO domain_scraper_profiles
                    (hostname, preferred_strategy, preferred_selector, requires_webview,
                     success_count, failure_count, last_success_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(hostname) DO UPDATE SET
                    preferred_strategy = excluded.preferred_strategy,
                    preferred_selector = excluded.preferred_selector,
                    requires_webview = excluded.requires_webview,
                    success_count = excluded.success_count,
                    failure_count = excluded.failure_count,
                    last_success_at = excluded.last_success_at,
                    updated_at = excluded.updated_at`,
                [
                    hostname,
                    preferredStrategy,
                    preferredSelector,
                    requiresWebview,
                    nextSuccessCount,
                    nextFailureCount,
                    lastSuccessAt,
                    now,
                ]
            );
        });
    } catch {
        // Non-fatal: adaptive memory should never interrupt scraping
    }
}

export async function getFeedHttpCache(url: string): Promise<FeedHttpCacheEntry | null> {
    if (!url) return null;
    try {
        const db = await getDatabase();
        const rows = await db.select<FeedHttpCacheRow>(
            'SELECT url, etag, last_modified, updated_at FROM feed_http_cache WHERE url = ?',
            [url]
        );
        const row = rows[0];
        if (!row) return null;
        return {
            url: row.url,
            etag: row.etag ?? null,
            lastModified: row.last_modified ?? null,
            updatedAt: Number(row.updated_at) || 0,
        };
    } catch {
        return null;
    }
}

export async function saveFeedHttpCache(
    url: string,
    etag: string | null,
    lastModified: string | null
): Promise<void> {
    if (!url || (!etag && !lastModified)) return;
    const now = Date.now();
    try {
        const db = await getDatabase();
        await db.execute(
            `INSERT INTO feed_http_cache (url, etag, last_modified, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(url) DO UPDATE SET
               etag = COALESCE(excluded.etag, feed_http_cache.etag),
               last_modified = COALESCE(excluded.last_modified, feed_http_cache.last_modified),
               updated_at = excluded.updated_at`,
            [url, etag, lastModified, now]
        );
    } catch {
        // Non-fatal
    }
}

export async function pruneOldFeedHttpCache({
    now = Date.now(),
    retentionDays = MAX_AGE_DAYS,
}: { now?: number; retentionDays?: number } = {}): Promise<number> {
    if (retentionDays <= 0) return 0;
    const cutoff = now - retentionDays * MS_PER_DAY;
    try {
        const db = await getDatabase();
        const result = await db.execute(
            'DELETE FROM feed_http_cache WHERE updated_at < ?',
            [cutoff]
        );
        return Number(result?.rowsAffected ?? 0);
    } catch {
        return 0;
    }
}
