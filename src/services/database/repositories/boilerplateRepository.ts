import { getDatabase } from '../index.js';
import { hashArticleBlock, normalizeBanglaText } from '../../../utils/articleCleaner.js';

export const DEFAULT_BOILERPLATE_THRESHOLD = 3;
const MAX_FINGERPRINTS_PER_SOURCE = 500;

interface FingerprintRow {
    block_hash: string;
    [key: string]: unknown;
}

// Lightweight in-memory cache of learned boilerplate hashes per sourceId
const learnedCache = new Map<string, Set<string>>();

export function clearLearnedBoilerplateCache(): void {
    learnedCache.clear();
}

/**
 * Returns a Set of block hashes learned as recurring boilerplate for `sourceId`
 * (blocks that have appeared verbatim in >= minSeenCount distinct articles).
 */
export async function getLearnedBoilerplateHashes(
    sourceId: string | null | undefined,
    minSeenCount: number = DEFAULT_BOILERPLATE_THRESHOLD
): Promise<Set<string>> {
    if (!sourceId) return new Set();
    const key = `${sourceId}::${minSeenCount}`;
    const cached = learnedCache.get(key);
    if (cached) {
        return cached;
    }

    try {
        const db = await getDatabase();
        const rows = await db.select<FingerprintRow>(
            `SELECT block_hash
             FROM source_block_fingerprints
             WHERE source_id = ? AND seen_count >= ?`,
            [String(sourceId), minSeenCount]
        );
        const hashes = new Set(rows.map((r) => r.block_hash));
        learnedCache.set(key, hashes);
        return hashes;
    } catch {
        return new Set();
    }
}

/**
 * Records normalized block fingerprints for a scraped article so recurring
 * site-specific footers, promos, and disclaimers are automatically learned
 * across distinct articles from the same source.
 *
 * Only distinct `articleKey`s increment `seen_count` so reopening the same
 * article repeatedly never turns real news prose into boilerplate.
 */
export async function recordArticleBlockFingerprints(
    sourceId: string | null | undefined,
    articleKey: string | null | undefined,
    blockTexts: readonly string[] = []
): Promise<void> {
    if (!sourceId || !articleKey || !Array.isArray(blockTexts) || blockTexts.length === 0) {
        return;
    }

    const src = String(sourceId);
    const artKey = String(articleKey);
    const now = Date.now();

    // Deduplicate hashes within this single article and skip overly short/long blocks
    const uniqueBlocks = new Map<string, string>();
    for (const raw of blockTexts) {
        const text = normalizeBanglaText(raw);
        if (text.length < 25 || text.length > 600) continue;
        const hash = hashArticleBlock(text);
        if (hash && !uniqueBlocks.has(hash)) {
            uniqueBlocks.set(hash, text.slice(0, 160));
        }
    }

    if (uniqueBlocks.size === 0) return;

    try {
        const db = await getDatabase();
        await db.transaction(async (tx) => {
            for (const [hash, sample] of uniqueBlocks.entries()) {
                await tx.execute(
                    `INSERT INTO source_block_fingerprints
                        (source_id, block_hash, sample_text, seen_count, last_article_id, updated_at)
                     VALUES (?, ?, ?, 1, ?, ?)
                     ON CONFLICT(source_id, block_hash) DO UPDATE SET
                        seen_count = CASE
                            WHEN source_block_fingerprints.last_article_id != excluded.last_article_id
                            THEN source_block_fingerprints.seen_count + 1
                            ELSE source_block_fingerprints.seen_count
                        END,
                        last_article_id = excluded.last_article_id,
                        updated_at = excluded.updated_at`,
                    [src, hash, sample, artKey, now]
                );
            }

            // Cap stored fingerprints per source so the table remains compact
            await tx.execute(
                `DELETE FROM source_block_fingerprints
                 WHERE source_id = ?
                   AND block_hash NOT IN (
                       SELECT block_hash
                       FROM source_block_fingerprints
                       WHERE source_id = ?
                       ORDER BY seen_count DESC, updated_at DESC
                       LIMIT ?
                   )`,
                [src, src, MAX_FINGERPRINTS_PER_SOURCE]
            );
        });

        // Invalidate cached sets for this source so newly learned hashes take effect immediately
        for (const key of Array.from(learnedCache.keys())) {
            if (key.startsWith(`${src}::`)) {
                learnedCache.delete(key);
            }
        }
    } catch {
        // Non-fatal: fingerprinting is a best-effort intelligence layer
    }
}
