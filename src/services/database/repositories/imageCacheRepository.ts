import { getDatabase } from '../index.js';
import { MAX_AGE_DAYS } from '../../../utils/dateUtils.js';
import type { DatabaseTransaction } from '../types.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const NEGATIVE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_CACHE_ENTRIES = 200;
export const MAX_CACHE_BYTES = 100 * 1024; // ~100 KB serialized key/value data cap

interface ImageCacheRow {
    url: string;
    value: string | null;
    expires_at?: number;
    last_accessed: number;
    [key: string]: unknown;
}

interface CountRow {
    count: number;
    [key: string]: unknown;
}

export interface ImageCacheLookupResult {
    hit: boolean;
    value: string | null;
    expiresAt?: number;
    lastAccessed?: number;
}

export interface ImageCacheWriteOptions {
    now?: number;
    maxEntries?: number;
    maxBytes?: number;
}

export interface ImageCacheBatchEntry {
    value?: string | null;
    expiresAt: number;
    lastAccessed?: number;
}

function estimateRowBytes(url: string | null | undefined, value: string | null | undefined): number {
    const urlLen = typeof url === 'string' ? url.length : 0;
    const valLen = typeof value === 'string' ? value.length : 4;
    // Approximate JSON/row key+value+metadata overhead
    return urlLen + valLen + 48;
}

async function enforceExpiryAndCapacity(
    tx: DatabaseTransaction,
    { now, maxEntries, maxBytes }: { now: number; maxEntries: number; maxBytes: number }
): Promise<void> {
    // 1. Delete expired entries
    await tx.execute('DELETE FROM image_cache WHERE expires_at <= ?', [now]);

    // 2. Fetch remaining rows ordered oldest-accessed first for LRU eviction
    const rows = await tx.select<ImageCacheRow>(
        'SELECT url, value, last_accessed FROM image_cache ORDER BY last_accessed ASC, url ASC'
    );

    let totalBytes = 0;
    const rowSizes = rows.map((r) => {
        const size = estimateRowBytes(r.url, r.value);
        totalBytes += size;
        return { url: r.url, size };
    });

    const toDelete: string[] = [];
    let remainingCount = rows.length;
    for (const item of rowSizes) {
        if (remainingCount <= maxEntries && totalBytes <= maxBytes) {
            break;
        }
        toDelete.push(item.url);
        remainingCount -= 1;
        totalBytes -= item.size;
    }

    for (const url of toDelete) {
        await tx.execute('DELETE FROM image_cache WHERE url = ?', [url]);
    }
}

export async function getImageCacheEntryFromDb(
    url: string | null | undefined,
    { now = Date.now() }: { now?: number } = {}
): Promise<ImageCacheLookupResult> {
    if (!url) return { hit: false, value: null };
    const db = await getDatabase();
    const rows = await db.select<ImageCacheRow>(
        'SELECT url, value, expires_at, last_accessed FROM image_cache WHERE url = ?',
        [url]
    );
    if (!rows.length) {
        return { hit: false, value: null };
    }

    const row = rows[0];
    if (typeof row.expires_at !== 'number' || row.expires_at <= now) {
        await db.execute('DELETE FROM image_cache WHERE url = ?', [url]);
        return { hit: false, value: null };
    }

    await db.execute('UPDATE image_cache SET last_accessed = ? WHERE url = ?', [now, url]);
    return {
        hit: true,
        value: row.value ?? null,
        expiresAt: row.expires_at,
        lastAccessed: now,
    };
}

export async function setImageCacheEntryInDb(
    url: string | null | undefined,
    value: string | null | undefined,
    {
        now = Date.now(),
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
    }: ImageCacheWriteOptions = {}
): Promise<void> {
    if (!url) return;
    const ttl = value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    const db = await getDatabase();

    await db.transaction(async (tx) => {
        await tx.execute(
            `INSERT INTO image_cache (url, value, expires_at, last_accessed)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(url) DO UPDATE SET
               value = excluded.value,
               expires_at = excluded.expires_at,
               last_accessed = excluded.last_accessed`,
            [url, value || null, now + ttl, now]
        );
        await enforceExpiryAndCapacity(tx, { now, maxEntries, maxBytes });
    });
}

export async function upsertImageCacheBatch(
    entries: Iterable<[string, ImageCacheBatchEntry]>,
    {
        now = Date.now(),
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
    }: ImageCacheWriteOptions = {}
): Promise<void> {
    const db = await getDatabase();
    await db.transaction(async (tx) => {
        for (const [url, entry] of entries) {
            if (!url || !entry) continue;
            await tx.execute(
                `INSERT INTO image_cache (url, value, expires_at, last_accessed)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(url) DO UPDATE SET
                   value = excluded.value,
                   expires_at = excluded.expires_at,
                   last_accessed = excluded.last_accessed`,
                [
                    url,
                    entry.value ?? null,
                    entry.expiresAt,
                    entry.lastAccessed ?? now,
                ]
            );
        }
        await enforceExpiryAndCapacity(tx, { now, maxEntries, maxBytes });
    });
}

export async function pruneExpiredImageCache({
    now = Date.now(),
    retentionDays = MAX_AGE_DAYS,
}: { now?: number; retentionDays?: number } = {}): Promise<number> {
    const db = await getDatabase();
    const cutoff = retentionDays > 0 ? now - retentionDays * MS_PER_DAY : 0;
    const result = await db.execute(
        'DELETE FROM image_cache WHERE expires_at <= ? OR last_accessed < ?',
        [now, cutoff]
    );
    return Number(result?.rowsAffected ?? 0);
}

export async function clearImageCacheInDb(): Promise<void> {
    const db = await getDatabase();
    await db.execute('DELETE FROM image_cache');
}

export async function countImageCacheEntries(): Promise<number> {
    const db = await getDatabase();
    const rows = await db.select<CountRow>('SELECT COUNT(*) AS count FROM image_cache');
    return Number(rows[0]?.count ?? 0);
}
