import { getDatabase } from '../index.js';

export interface StoredArticleEmbedding {
    articleId: string;
    modelId: string;
    contentHash: string;
    dimensions: number;
    vector: Float32Array;
    updatedAt: number;
}

interface EmbeddingRow extends Record<string, unknown> {
    article_id: string;
    model_id: string;
    content_hash: string;
    dimensions: number;
    vector_b64: string;
    updated_at: number;
}

interface AiCacheRow extends Record<string, unknown> {
    cache_key: string;
    feature: string;
    provider: string;
    payload_json: string;
    created_at: number;
    expires_at: number | null;
}

export interface AiCacheEntry<T = unknown> {
    cacheKey: string;
    feature: string;
    provider: string;
    payload: T;
    createdAt: number;
    expiresAt: number | null;
}

/** Encodes a Float32Array to compact little-endian Base64 (portable across sql.js and Tauri JSON IPC). */
export function encodeFloat32Base64(vector: Float32Array | number[]): string {
    const f32 = vector instanceof Float32Array ? vector : Float32Array.from(vector);
    const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

/** Decodes a Base64-encoded Float32Array back to a normalized numeric vector. */
export function decodeFloat32Base64(b64: string): Float32Array {
    if (!b64) return new Float32Array(0);
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    if (bytes.byteLength % 4 !== 0) return new Float32Array(0);
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

export async function upsertArticleEmbeddings(
    items: Array<{
        articleId: string;
        modelId: string;
        contentHash: string;
        vector: Float32Array | number[];
    }>
): Promise<void> {
    if (!items.length) return;
    const db = await getDatabase();
    const now = Date.now();
    await db.transaction(async (tx) => {
        for (const item of items) {
            if (!item.articleId || !item.vector.length) continue;
            const b64 = encodeFloat32Base64(item.vector);
            await tx.execute(
                `INSERT INTO article_embeddings (article_id, model_id, content_hash, dimensions, vector_b64, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(article_id) DO UPDATE SET
                   model_id = excluded.model_id,
                   content_hash = excluded.content_hash,
                   dimensions = excluded.dimensions,
                   vector_b64 = excluded.vector_b64,
                   updated_at = excluded.updated_at`,
                [item.articleId, item.modelId, item.contentHash, item.vector.length, b64, now]
            );
        }
    });
}

export async function getArticleEmbeddingsByModel(
    modelId: string,
    articleIds?: string[]
): Promise<Map<string, StoredArticleEmbedding>> {
    const db = await getDatabase();
    const result = new Map<string, StoredArticleEmbedding>();
    let rows: EmbeddingRow[];

    if (articleIds && articleIds.length > 0) {
        // Chunk IN-clauses so SQLite variable limits are never exceeded
        rows = [];
        const chunkSize = 250;
        for (let i = 0; i < articleIds.length; i += chunkSize) {
            const slice = articleIds.slice(i, i + chunkSize);
            const placeholders = slice.map(() => '?').join(',');
            const part = await db.select<EmbeddingRow>(
                `SELECT article_id, model_id, content_hash, dimensions, vector_b64, updated_at
                 FROM article_embeddings
                 WHERE model_id = ? AND article_id IN (${placeholders})`,
                [modelId, ...slice]
            );
            rows.push(...part);
        }
    } else {
        rows = await db.select<EmbeddingRow>(
            `SELECT article_id, model_id, content_hash, dimensions, vector_b64, updated_at
             FROM article_embeddings
             WHERE model_id = ?
             ORDER BY updated_at DESC
             LIMIT 1500`,
            [modelId]
        );
    }

    for (const row of rows) {
        const vector = decodeFloat32Base64(row.vector_b64);
        if (vector.length > 0) {
            result.set(row.article_id, {
                articleId: row.article_id,
                modelId: row.model_id,
                contentHash: row.content_hash,
                dimensions: row.dimensions,
                vector,
                updatedAt: row.updated_at,
            });
        }
    }
    return result;
}

export async function countArticleEmbeddings(modelId?: string): Promise<number> {
    const db = await getDatabase();
    const rows = modelId
        ? await db.select<{ cnt: number }>(
              'SELECT COUNT(*) AS cnt FROM article_embeddings WHERE model_id = ?',
              [modelId]
          )
        : await db.select<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM article_embeddings');
    return Number(rows[0]?.cnt ?? 0);
}

export async function clearArticleEmbeddings(): Promise<void> {
    const db = await getDatabase();
    await db.execute('DELETE FROM article_embeddings');
}

export async function getAiCacheEntry<T = unknown>(cacheKey: string): Promise<AiCacheEntry<T> | null> {
    const db = await getDatabase();
    const rows = await db.select<AiCacheRow>(
        `SELECT cache_key, feature, provider, payload_json, created_at, expires_at
         FROM ai_cache
         WHERE cache_key = ?`,
        [cacheKey]
    );
    if (!rows.length) return null;
    const row = rows[0];
    if (row.expires_at != null && row.expires_at <= Date.now()) {
        void db.execute('DELETE FROM ai_cache WHERE cache_key = ?', [cacheKey]).catch(() => {});
        return null;
    }
    try {
        return {
            cacheKey: row.cache_key,
            feature: row.feature,
            provider: row.provider,
            payload: JSON.parse(row.payload_json) as T,
            createdAt: row.created_at,
            expiresAt: row.expires_at,
        };
    } catch {
        return null;
    }
}

export async function saveAiCacheEntry<T = unknown>(
    cacheKey: string,
    feature: string,
    provider: string,
    payload: T,
    ttlMs: number = 7 * 24 * 60 * 60 * 1000
): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();
    const expiresAt = ttlMs > 0 ? now + ttlMs : null;
    await db.execute(
        `INSERT INTO ai_cache (cache_key, feature, provider, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           feature = excluded.feature,
           provider = excluded.provider,
           payload_json = excluded.payload_json,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`,
        [cacheKey, feature, provider, JSON.stringify(payload), now, expiresAt]
    );
}

export async function clearAiCache(feature?: string): Promise<void> {
    const db = await getDatabase();
    if (feature) {
        await db.execute('DELETE FROM ai_cache WHERE feature = ?', [feature]);
    } else {
        await db.execute('DELETE FROM ai_cache');
    }
}

export async function pruneOrphanedArticleEmbeddings(): Promise<number> {
    const db = await getDatabase();
    const result = await db.execute(
        `DELETE FROM article_embeddings
         WHERE article_id NOT IN (SELECT id FROM articles)`
    );
    return Number(result?.rowsAffected ?? 0);
}

export async function pruneExpiredAiCache({
    now = Date.now(),
}: { now?: number } = {}): Promise<number> {
    const db = await getDatabase();
    const result = await db.execute(
        `DELETE FROM ai_cache
         WHERE expires_at IS NOT NULL AND expires_at <= ?`,
        [now]
    );
    return Number(result?.rowsAffected ?? 0);
}
