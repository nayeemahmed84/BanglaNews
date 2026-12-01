import { getDatabase } from './index.js';
import { PREFERENCE_KEYS } from './repositories/preferencesRepository.js';
import type { IndexedDBFactoryLike } from './types.js';
import type { OfflineArticle } from './repositories/offlineArticlesRepository.js';

export const LEGACY_OFFLINE_DB_NAME = 'BanglaNews_Offline';
export const LEGACY_OFFLINE_STORE_NAME = 'articles';

export interface MigrateLegacyOfflineOptions {
    indexedDBFactory?: IndexedDBFactoryLike | null;
}

export interface MigrateLegacyOfflineResult {
    migrated: boolean;
    alreadyCompleted: boolean;
    importedCount: number;
}

async function readLegacyIndexedDbArticles(
    indexedDBFactory: IndexedDBFactoryLike | null | undefined
): Promise<unknown[]> {
    if (!indexedDBFactory || typeof indexedDBFactory.open !== 'function') {
        return [];
    }

    // Avoid creating an empty legacy database if indexedDB.databases() tells us it doesn't exist
    if (typeof indexedDBFactory.databases === 'function') {
        try {
            const dbs = await indexedDBFactory.databases();
            const exists = Array.isArray(dbs) && dbs.some((d) => d?.name === LEGACY_OFFLINE_DB_NAME);
            if (!exists) {
                return [];
            }
        } catch {
            // Fall through to open() if databases() is unsupported/restricted
        }
    }

    return new Promise<unknown[]>((resolve, reject) => {
        let request: IDBOpenDBRequest;
        try {
            request = indexedDBFactory.open(LEGACY_OFFLINE_DB_NAME, 1);
        } catch (err) {
            reject(err);
            return;
        }

        let createdFresh = false;
        request.onupgradeneeded = () => {
            createdFresh = true;
        };

        request.onsuccess = (event: Event) => {
            const legacyDb = (event.target as IDBOpenDBRequest).result;
            try {
                if (createdFresh || !legacyDb.objectStoreNames.contains(LEGACY_OFFLINE_STORE_NAME)) {
                    legacyDb.close();
                    resolve([]);
                    return;
                }

                const tx = legacyDb.transaction([LEGACY_OFFLINE_STORE_NAME], 'readonly');
                const store = tx.objectStore(LEGACY_OFFLINE_STORE_NAME);
                const getAllReq = store.getAll();

                getAllReq.onsuccess = () => {
                    const rows = Array.isArray(getAllReq.result) ? (getAllReq.result as unknown[]) : [];
                    legacyDb.close();
                    resolve(rows);
                };
                getAllReq.onerror = () => {
                    const err = getAllReq.error;
                    legacyDb.close();
                    reject(err || new Error('Failed to read legacy IndexedDB offline articles'));
                };
            } catch (err) {
                legacyDb.close();
                reject(err);
            }
        };

        request.onerror = (event: Event) => {
            reject(
                (event.target as IDBOpenDBRequest | null)?.error ||
                    new Error('Failed to open legacy IndexedDB offline store')
            );
        };
    });
}

/**
 * Migrates saved offline articles from the legacy `BanglaNews_Offline` IndexedDB
 * database into SQLite `offline_articles` in a single atomic transaction.
 *
 * - Never deletes the legacy IndexedDB store (retained until Action 8).
 * - If migration fails, throws so callers can report the failure and leaves
 *   the migration marker unset so a retry succeeds later.
 */
export async function migrateLegacyOfflineArticlesOnce({
    indexedDBFactory = typeof globalThis !== 'undefined' ? globalThis.indexedDB : null,
}: MigrateLegacyOfflineOptions = {}): Promise<MigrateLegacyOfflineResult> {
    const db = await getDatabase();

    const markerRows = await db.select('SELECT value_json FROM preferences WHERE key = ?', [
        PREFERENCE_KEYS.LEGACY_OFFLINE_MIGRATED,
    ]);
    if (markerRows.length > 0) {
        return { migrated: false, alreadyCompleted: true, importedCount: 0 };
    }

    const legacyArticles = await readLegacyIndexedDbArticles(indexedDBFactory);
    const now = Date.now();
    const validArticles: OfflineArticle[] = [];

    for (const rawItem of legacyArticles) {
        if (!rawItem || typeof rawItem !== 'object') {
            continue;
        }
        const item = rawItem as Record<string, unknown>;
        if (typeof item.id !== 'string' || !item.id.trim()) {
            continue;
        }
        const savedAt =
            typeof item.savedAt === 'number' && Number.isFinite(item.savedAt) ? item.savedAt : now;
        validArticles.push({
            ...item,
            id: item.id,
            savedAt,
        });
    }

    await db.transaction(async (tx) => {
        const check = await tx.select('SELECT key FROM preferences WHERE key = ?', [
            PREFERENCE_KEYS.LEGACY_OFFLINE_MIGRATED,
        ]);
        if (check.length > 0) {
            return;
        }

        for (const item of validArticles) {
            await tx.execute(
                `INSERT OR IGNORE INTO offline_articles (article_id, saved_at, article_json)
                 VALUES (?, ?, ?)`,
                [item.id, item.savedAt, JSON.stringify(item)]
            );
        }

        await tx.execute(
            `INSERT INTO preferences (key, value_json, updated_at)
             VALUES (?, ?, ?)`,
            [
                PREFERENCE_KEYS.LEGACY_OFFLINE_MIGRATED,
                JSON.stringify({ completedAt: now, importedCount: validArticles.length }),
                now,
            ]
        );
    });

    return {
        migrated: true,
        alreadyCompleted: false,
        importedCount: validArticles.length,
    };
}
