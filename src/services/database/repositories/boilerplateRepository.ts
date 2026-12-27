import { getDatabase } from '../index.js';
import {
    createEmptyLearnedProfile,
    hashArticleBlock,
    normalizeBanglaText,
    type CleanerObservation,
    type LearnedCleanerProfile,
} from '../../../utils/articleCleaner.js';

export const DEFAULT_BOILERPLATE_THRESHOLD = 3;
export const SUSPECT_BOILERPLATE_THRESHOLD = 2;
export const SELECTOR_LEARNING_THRESHOLD = 2;
export const MEDIA_LEARNING_THRESHOLD = 3;
export const INLINE_PATTERN_THRESHOLD = 3;
export const LEADING_SYMBOL_THRESHOLD = 2;
export const USER_PATTERN_THRESHOLD = 1;
export const GLOBAL_CLEANER_SOURCE_ID = '*';

const MAX_FINGERPRINTS_PER_SOURCE = 500;
const MAX_PATTERNS_PER_TYPE = 250;
const MAX_RECENT_ARTICLE_IDS = 8;

type CleanerPatternType =
    | 'selector'
    | 'media_url'
    | 'inline_prefix'
    | 'inline_suffix'
    | 'leading_symbol'
    | 'suspect_hash'
    | 'user_text';

export interface UserCleanerPattern {
    sourceId: string;
    patternValue: string;
    updatedAt: number;
}

interface FingerprintRow {
    block_hash: string;
    [key: string]: unknown;
}

interface PatternRow {
    pattern_type: CleanerPatternType;
    pattern_value: string;
    seen_count: number;
    [key: string]: unknown;
}

interface ExistingPatternRow {
    seen_count: number;
    recent_article_ids: string;
    [key: string]: unknown;
}

// Lightweight in-memory caches per sourceId (0ms on repeat article loads)
const learnedCache = new Map<string, Set<string>>();
const profileCache = new Map<string, LearnedCleanerProfile>();

export function clearLearnedBoilerplateCache(): void {
    learnedCache.clear();
    profileCache.clear();
}

const invalidateSourceCaches = (src: string): void => {
    profileCache.delete(src);
    for (const key of Array.from(learnedCache.keys())) {
        if (key.startsWith(`${src}::`)) {
            learnedCache.delete(key);
        }
    }
};

const parseArticleIdList = (raw: string | null | undefined): string[] =>
    String(raw || '')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);

const encodeArticleIdList = (ids: string[]): string =>
    ids.slice(-MAX_RECENT_ARTICLE_IDS).join('|');

/**
 * Returns a Set of block hashes learned as recurring boilerplate for `sourceId`
 * (blocks that have appeared verbatim in >= minSeenCount distinct articles, plus
 * unusual/suspect blocks promoted after 2 distinct articles).
 */
export async function getLearnedBoilerplateHashes(
    sourceId: string | null | undefined,
    minSeenCount: number = DEFAULT_BOILERPLATE_THRESHOLD
): Promise<Set<string>> {
    if (!sourceId) return new Set();
    const src = String(sourceId);
    const key = `${src}::${minSeenCount}`;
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
            [src, minSeenCount]
        );
        const hashes = new Set(rows.map((r) => r.block_hash));

        // Also include fast-promoted unusual/suspect hashes (threshold = 2 distinct articles)
        try {
            const suspectRows = await db.select<{ pattern_value: string }>(
                `SELECT pattern_value
                 FROM source_cleaner_patterns
                 WHERE source_id = ? AND pattern_type = 'suspect_hash' AND seen_count >= ?`,
                [src, SUSPECT_BOILERPLATE_THRESHOLD]
            );
            for (const row of suspectRows) {
                if (row.pattern_value) hashes.add(row.pattern_value);
            }
        } catch {
            // Table may not exist on unmigrated mock DBs; non-fatal
        }

        learnedCache.set(key, hashes);
        return hashes;
    } catch {
        return new Set();
    }
}

/**
 * Loads the complete adaptive cleaner memory for `sourceId` (cached in memory for 0ms lookup):
 * - learnedHashes: recurring boilerplate blocks (3+ articles, or 2+ for unusual/suspect blocks)
 * - learnedSelectors: unusual DOM classes/IDs repeatedly stripped across 2+ articles
 * - learnedMediaUrls: recurring in-body promo/banner image URLs across 3+ articles
 * - learnedPrefixes / learnedSuffixes: recurring source-specific inline tags across 3+ articles
 */
export async function getLearnedCleanerProfile(
    sourceId: string | null | undefined
): Promise<LearnedCleanerProfile> {
    const src = sourceId ? String(sourceId) : null;
    const cacheKey = src || GLOBAL_CLEANER_SOURCE_ID;
    const cached = profileCache.get(cacheKey);
    if (cached) {
        return cached;
    }

    const profile = createEmptyLearnedProfile();
    try {
        if (src) {
            const hashes = await getLearnedBoilerplateHashes(src, DEFAULT_BOILERPLATE_THRESHOLD);
            for (const h of hashes) profile.learnedHashes.add(h);
        }

        const db = await getDatabase();
        const rows = src
            ? await db.select<PatternRow>(
                  `SELECT pattern_type, pattern_value, seen_count
                   FROM source_cleaner_patterns
                   WHERE (source_id = ? AND seen_count >= ?)
                      OR (source_id IN (?, ?) AND pattern_type = 'user_text' AND seen_count >= ?)`,
                  [src, SUSPECT_BOILERPLATE_THRESHOLD, src, GLOBAL_CLEANER_SOURCE_ID, USER_PATTERN_THRESHOLD]
              )
            : await db.select<PatternRow>(
                  `SELECT pattern_type, pattern_value, seen_count
                   FROM source_cleaner_patterns
                   WHERE source_id = ? AND pattern_type = 'user_text' AND seen_count >= ?`,
                  [GLOBAL_CLEANER_SOURCE_ID, USER_PATTERN_THRESHOLD]
              );

        for (const row of rows) {
            const count = Number(row.seen_count) || 0;
            if (!row.pattern_value) continue;
            switch (row.pattern_type) {
                case 'suspect_hash':
                    if (count >= SUSPECT_BOILERPLATE_THRESHOLD) {
                        profile.learnedHashes.add(row.pattern_value);
                    }
                    break;
                case 'selector':
                    if (count >= SELECTOR_LEARNING_THRESHOLD) {
                        profile.learnedSelectors.add(row.pattern_value);
                    }
                    break;
                case 'media_url':
                    if (count >= MEDIA_LEARNING_THRESHOLD) {
                        profile.learnedMediaUrls.add(row.pattern_value);
                    }
                    break;
                case 'inline_prefix':
                    if (count >= INLINE_PATTERN_THRESHOLD) {
                        profile.learnedPrefixes.add(row.pattern_value);
                    }
                    break;
                case 'inline_suffix':
                    if (count >= INLINE_PATTERN_THRESHOLD) {
                        profile.learnedSuffixes.add(row.pattern_value);
                    }
                    break;
                case 'leading_symbol':
                    if (count >= LEADING_SYMBOL_THRESHOLD) {
                        profile.learnedLeadingSymbols.add(row.pattern_value);
                    }
                    break;
                case 'user_text':
                    if (count >= USER_PATTERN_THRESHOLD) {
                        profile.userNoisePatterns.add(row.pattern_value);
                    }
                    break;
            }
        }

        profileCache.set(cacheKey, profile);
        return profile;
    } catch {
        return profile;
    }
}

/**
 * Adds a user-highlighted noise word, letter, HTML entity, or phrase directly to
 * the cleaner database (`source_cleaner_patterns` with `pattern_type = 'user_text'`).
 * Active immediately (`seen_count >= 1`) for the target source or globally (`'*'`).
 */
export async function addUserCleanerPattern(
    sourceId: string | null | undefined,
    rawText: string,
    options: { global?: boolean } = {}
): Promise<{ ok: boolean; normalized: string; targetSourceId: string }> {
    const normalized = normalizeBanglaText(rawText);
    if (!normalized || normalized.length > 500) {
        return { ok: false, normalized: '', targetSourceId: '' };
    }

    const targetSourceId =
        options.global || !sourceId ? GLOBAL_CLEANER_SOURCE_ID : String(sourceId);
    const now = Date.now();

    try {
        const db = await getDatabase();
        await db.execute(
            `INSERT INTO source_cleaner_patterns
                (source_id, pattern_type, pattern_value, sample_text, seen_count, recent_article_ids, updated_at)
             VALUES (?, 'user_text', ?, ?, 100, 'user', ?)
             ON CONFLICT(source_id, pattern_type, pattern_value) DO UPDATE SET
                seen_count = MAX(source_cleaner_patterns.seen_count, 100),
                updated_at = excluded.updated_at`,
            [targetSourceId, normalized, normalized.slice(0, 140), now]
        );

        if (targetSourceId === GLOBAL_CLEANER_SOURCE_ID) {
            clearLearnedBoilerplateCache();
        } else {
            invalidateSourceCaches(targetSourceId);
        }
        return { ok: true, normalized, targetSourceId };
    } catch {
        return { ok: false, normalized, targetSourceId };
    }
}

/**
 * Removes a user-added cleaner pattern (used for Undo or pattern management).
 */
export async function removeUserCleanerPattern(
    sourceId: string | null | undefined,
    patternValue: string
): Promise<boolean> {
    const normalized = normalizeBanglaText(patternValue);
    const targetSourceId = sourceId ? String(sourceId) : GLOBAL_CLEANER_SOURCE_ID;
    if (!normalized) return false;

    try {
        const db = await getDatabase();
        await db.execute(
            `DELETE FROM source_cleaner_patterns
             WHERE source_id = ? AND pattern_type = 'user_text' AND pattern_value = ?`,
            [targetSourceId, normalized]
        );

        if (targetSourceId === GLOBAL_CLEANER_SOURCE_ID) {
            clearLearnedBoilerplateCache();
        } else {
            invalidateSourceCaches(targetSourceId);
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Lists all user-added cleaner patterns, optionally scoped to a specific source (+ global).
 */
export async function listUserCleanerPatterns(
    sourceId?: string | null
): Promise<UserCleanerPattern[]> {
    try {
        const db = await getDatabase();
        const rows = sourceId
            ? await db.select<{ source_id: string; pattern_value: string; updated_at: number }>(
                  `SELECT source_id, pattern_value, updated_at
                   FROM source_cleaner_patterns
                   WHERE pattern_type = 'user_text' AND source_id IN (?, ?)
                   ORDER BY updated_at DESC`,
                  [String(sourceId), GLOBAL_CLEANER_SOURCE_ID]
              )
            : await db.select<{ source_id: string; pattern_value: string; updated_at: number }>(
                  `SELECT source_id, pattern_value, updated_at
                   FROM source_cleaner_patterns
                   WHERE pattern_type = 'user_text'
                   ORDER BY updated_at DESC`
              );
        return rows.map((r) => ({
            sourceId: r.source_id,
            patternValue: r.pattern_value,
            updatedAt: Number(r.updated_at) || 0,
        }));
    } catch {
        return [];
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
        if (text.length < 12 || text.length > 600) continue;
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

        invalidateSourceCaches(src);
    } catch {
        // Non-fatal: fingerprinting is a best-effort intelligence layer
    }
}

/**
 * Records all self-learning observations from a loaded article in one fast transaction:
 * - Standard block text fingerprints (3+ distinct articles -> learned boilerplate)
 * - Unusual/suspect block hashes (2+ distinct articles -> fast-promoted boilerplate)
 * - Unusual removed DOM selectors (2+ distinct articles -> auto-stripped wrappers)
 * - Recurring in-body banner/promo media URLs (3+ distinct articles -> auto-stripped images)
 * - Recurring source-specific inline prefixes & suffixes (3+ distinct articles -> auto-stripped tags)
 *
 * Uses a per-pattern recent article ID ring buffer so reopening or alternating between
 * already-seen articles NEVER falsely inflates `seen_count`.
 */
export async function recordCleanerObservations(
    sourceId: string | null | undefined,
    articleKey: string | null | undefined,
    observation: Partial<CleanerObservation> | null | undefined
): Promise<void> {
    if (!sourceId || !articleKey || !observation) return;

    const src = String(sourceId);
    const artKey = String(articleKey).replace(/\|/g, '_').slice(0, 180);
    const now = Date.now();

    // 1. Record standard block fingerprints (keeps existing table & APIs in sync)
    if (observation.blockTexts && observation.blockTexts.length > 0) {
        await recordArticleBlockFingerprints(src, artKey, observation.blockTexts);
    }

    // 2. Collect deduplicated pattern observations for `source_cleaner_patterns`
    const patternEntries: Array<{ type: CleanerPatternType; value: string; sample: string }> = [];
    const seenKeys = new Set<string>();
    const addPattern = (type: CleanerPatternType, value: string, sample = '') => {
        const cleanVal = value.trim();
        if (!cleanVal) return;
        const composite = `${type}::${cleanVal}`;
        if (seenKeys.has(composite)) return;
        seenKeys.add(composite);
        patternEntries.push({ type, value: cleanVal, sample: sample.slice(0, 140) });
    };

    for (const raw of observation.suspectBlockTexts || []) {
        const text = normalizeBanglaText(raw);
        if (text.length < 12 || text.length > 600) continue;
        const hash = hashArticleBlock(text);
        if (hash) addPattern('suspect_hash', hash, text);
    }

    for (const selector of observation.removedSelectors || []) {
        if (selector && (selector.startsWith('.') || selector.startsWith('#'))) {
            addPattern('selector', selector, selector);
        }
    }

    for (const mediaUrl of observation.bodyMediaUrls || []) {
        if (mediaUrl) {
            addPattern('media_url', mediaUrl, mediaUrl);
        }
    }

    for (const prefix of observation.inlinePrefixCandidates || []) {
        if (prefix && prefix.length >= 3 && prefix.length <= 35) {
            addPattern('inline_prefix', prefix, prefix);
        }
    }

    for (const suffix of observation.inlineSuffixCandidates || []) {
        if (suffix && suffix.length >= 2 && suffix.length <= 35) {
            addPattern('inline_suffix', suffix, suffix);
        }
    }

    for (const sym of observation.leadingSymbolCandidates || []) {
        const cleanSym = normalizeBanglaText(sym);
        if (cleanSym && cleanSym.length >= 1 && cleanSym.length <= 24) {
            addPattern('leading_symbol', cleanSym, cleanSym);
        }
    }

    if (patternEntries.length === 0) return;

    try {
        const db = await getDatabase();
        const touchedTypes = new Set<CleanerPatternType>();

        await db.transaction(async (tx) => {
            for (const entry of patternEntries) {
                touchedTypes.add(entry.type);
                const existingRows = await tx.select<ExistingPatternRow>(
                    `SELECT seen_count, recent_article_ids
                     FROM source_cleaner_patterns
                     WHERE source_id = ? AND pattern_type = ? AND pattern_value = ?`,
                    [src, entry.type, entry.value]
                );
                const existing = existingRows[0];

                if (!existing) {
                    await tx.execute(
                        `INSERT INTO source_cleaner_patterns
                            (source_id, pattern_type, pattern_value, sample_text, seen_count, recent_article_ids, updated_at)
                         VALUES (?, ?, ?, ?, 1, ?, ?)`,
                        [src, entry.type, entry.value, entry.sample, artKey, now]
                    );
                    continue;
                }

                const recentIds = parseArticleIdList(existing.recent_article_ids);
                if (recentIds.includes(artKey)) {
                    // Already observed in this exact article; refresh timestamp without inflating seen_count
                    await tx.execute(
                        `UPDATE source_cleaner_patterns
                         SET updated_at = ?
                         WHERE source_id = ? AND pattern_type = ? AND pattern_value = ?`,
                        [now, src, entry.type, entry.value]
                    );
                } else {
                    const nextCount = (Number(existing.seen_count) || 0) + 1;
                    recentIds.push(artKey);
                    await tx.execute(
                        `UPDATE source_cleaner_patterns
                         SET seen_count = ?, recent_article_ids = ?, updated_at = ?
                         WHERE source_id = ? AND pattern_type = ? AND pattern_value = ?`,
                        [nextCount, encodeArticleIdList(recentIds), now, src, entry.type, entry.value]
                    );
                }
            }

            // Keep table bounded per (source_id, pattern_type)
            for (const pType of touchedTypes) {
                await tx.execute(
                    `DELETE FROM source_cleaner_patterns
                     WHERE source_id = ? AND pattern_type = ?
                       AND pattern_value NOT IN (
                           SELECT pattern_value
                           FROM source_cleaner_patterns
                           WHERE source_id = ? AND pattern_type = ?
                           ORDER BY seen_count DESC, updated_at DESC
                           LIMIT ?
                       )`,
                    [src, pType, src, pType, MAX_PATTERNS_PER_TYPE]
                );
            }
        });

        invalidateSourceCaches(src);
    } catch {
        // Non-fatal: adaptive cleaner memory should never interrupt reading
    }
}
