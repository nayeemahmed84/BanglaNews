import { getDatabase } from './index.js';
import { PREFERENCE_KEYS, getPreference, setPreference } from './repositories/preferencesRepository.js';
import { migrateLegacyUserDataOnce } from './legacyUserDataMigration.js';
import { migrateLegacyOfflineArticlesOnce, LEGACY_OFFLINE_DB_NAME } from './legacyOfflineMigration.js';
import type { IndexedDBFactoryLike, StorageLike } from './types.js';

interface LegacyCutoverMarker {
    completedAt?: number;
    historyCorrupted?: boolean;
    corruptedKeys?: string[];
    importedOfflineCount?: number;
}

export interface LegacyCutoverOptions {
    storage?: StorageLike | null;
    indexedDBFactory?: IndexedDBFactoryLike | null;
    defaultSettings?: Record<string, unknown> | null;
}

export interface LegacyCutoverResult {
    alreadyCompleted: boolean;
    migrated: boolean;
    historyCorrupted: boolean;
    corruptedKeys: string[];
    importedOfflineCount: number;
}

/**
 * Exact set of legacy localStorage keys owned by BanglaNews prior to SQLite cutover.
 * Unrelated browser storage keys are never touched.
 */
export const LEGACY_LOCAL_STORAGE_KEYS: readonly string[] = Object.freeze([
    'app_settings',
    'theme',
    'view_mode',
    'news_font_size',
    'weather_location_consent',
    'last_visit_time',
    'bookmarked_news_ids',
    'followed_topics',
    'reading_history_v1',
    'read_news_ids',
    'read_activity_log',
    'news_cache',
    'bangla_news_image_cache',
]);

async function deleteLegacyOfflineIndexedDb(
    indexedDBFactory: IndexedDBFactoryLike | null | undefined
): Promise<boolean> {
    if (!indexedDBFactory || typeof indexedDBFactory.deleteDatabase !== 'function') {
        return false;
    }

    if (typeof indexedDBFactory.databases === 'function') {
        try {
            const dbs = await indexedDBFactory.databases();
            const exists = Array.isArray(dbs) && dbs.some((d) => d?.name === LEGACY_OFFLINE_DB_NAME);
            if (!exists) {
                return false;
            }
        } catch {
            // fall through to deleteDatabase
        }
    }

    return new Promise<boolean>((resolve) => {
        try {
            const req = indexedDBFactory.deleteDatabase!(LEGACY_OFFLINE_DB_NAME);
            req.onsuccess = () => resolve(true);
            req.onerror = () => resolve(false);
            req.onblocked = () => resolve(false);
        } catch {
            resolve(false);
        }
    });
}

/**
 * Runs all legacy storage importers and performs post-commit cleanup once:
 * 1. Migrates legacy localStorage preferences, bookmarks, topics, and reading history.
 * 2. Migrates legacy `BanglaNews_Offline` IndexedDB articles.
 * 3. Writes the unified cutover marker ONLY after both importers commit.
 * 4. Removes migrated legacy localStorage keys (preserving any corrupt keys for recovery
 *    and never clearing unrelated browser storage) and deletes `BanglaNews_Offline`.
 */
export async function runLegacyStorageCutover({
    storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : null,
    indexedDBFactory = typeof globalThis !== 'undefined' ? globalThis.indexedDB : null,
    defaultSettings = null,
}: LegacyCutoverOptions = {}): Promise<LegacyCutoverResult> {
    await getDatabase();

    const existingMarker = await getPreference<LegacyCutoverMarker | null>(
        PREFERENCE_KEYS.LEGACY_CUTOVER_COMPLETED,
        null
    );
    if (existingMarker) {
        return {
            alreadyCompleted: true,
            migrated: false,
            historyCorrupted: Boolean(existingMarker.historyCorrupted),
            corruptedKeys: Array.isArray(existingMarker.corruptedKeys) ? existingMarker.corruptedKeys : [],
            importedOfflineCount: 0,
        };
    }

    // 1. Run user-data importer (transactional, idempotent)
    const userResult = await migrateLegacyUserDataOnce({ storage, defaultSettings });

    // 2. Run offline-articles importer (transactional, idempotent)
    // If this throws, we DO NOT write the cutover marker and DO NOT delete any legacy storage!
    const offlineResult = await migrateLegacyOfflineArticlesOnce({ indexedDBFactory });

    const corruptedKeys = Array.isArray(userResult.corruptedKeys) ? userResult.corruptedKeys : [];
    const corruptedSet = new Set(corruptedKeys);

    // 3. Commit unified cutover marker ONLY after both importers have committed
    await setPreference(PREFERENCE_KEYS.LEGACY_CUTOVER_COMPLETED, {
        completedAt: Date.now(),
        historyCorrupted: Boolean(userResult.historyCorrupted),
        corruptedKeys,
        importedOfflineCount: offlineResult.importedCount || 0,
    });

    // 4. Clean up successfully migrated legacy localStorage keys (preserve corrupt & unrelated keys)
    if (storage && typeof storage.removeItem === 'function') {
        for (const key of LEGACY_LOCAL_STORAGE_KEYS) {
            if (corruptedSet.has(key)) {
                continue;
            }
            try {
                storage.removeItem(key);
            } catch {
                // ignore individual cleanup errors
            }
        }
    }

    // 5. Remove legacy BanglaNews_Offline IndexedDB database after confirmed SQLite commit
    await deleteLegacyOfflineIndexedDb(indexedDBFactory);

    return {
        alreadyCompleted: false,
        migrated: Boolean(userResult.migrated || offlineResult.migrated),
        historyCorrupted: Boolean(userResult.historyCorrupted),
        corruptedKeys,
        importedOfflineCount: offlineResult.importedCount || 0,
    };
}
