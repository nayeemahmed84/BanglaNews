import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
    saveForOffline,
    getOfflineArticles,
    removeOfflineArticle,
    isArticleSaved,
    replaceOfflineArticles,
} from './offlineStorage.js';
import {
    saveOfflineArticleInDb,
} from './database/repositories/offlineArticlesRepository.js';
import {
    migrateLegacyOfflineArticlesOnce,
    LEGACY_OFFLINE_DB_NAME,
    LEGACY_OFFLINE_STORE_NAME,
} from './database/legacyOfflineMigration.js';
import {
    configureDatabase,
    closeDatabase,
    resetDatabaseForTests,
    getDatabase,
} from './database/index.js';

async function seedLegacyIndexedDb(fakeIdb: IDBFactory, articles: Array<Record<string, unknown>>): Promise<void> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = fakeIdb.open(LEGACY_OFFLINE_DB_NAME, 1);
        req.onupgradeneeded = (e) => {
            const d = (e.target as IDBOpenDBRequest).result;
            if (!d.objectStoreNames.contains(LEGACY_OFFLINE_STORE_NAME)) {
                d.createObjectStore(LEGACY_OFFLINE_STORE_NAME, { keyPath: 'id' });
            }
        };
        req.onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result);
        req.onerror = (e) => reject((e.target as IDBOpenDBRequest).error);
    });

    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([LEGACY_OFFLINE_STORE_NAME], 'readwrite');
        const store = tx.objectStore(LEGACY_OFFLINE_STORE_NAME);
        for (const art of articles) {
            store.put(art);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
    db.close();
}

async function readLegacyIndexedDb(fakeIdb: IDBFactory): Promise<Array<{ id: string; [key: string]: unknown }>> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = fakeIdb.open(LEGACY_OFFLINE_DB_NAME, 1);
        req.onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result);
        req.onerror = (e) => reject((e.target as IDBOpenDBRequest).error);
    });

    const rows = await new Promise<Array<{ id: string; [key: string]: unknown }>>((resolve, reject) => {
        const tx = db.transaction([LEGACY_OFFLINE_STORE_NAME], 'readonly');
        const store = tx.objectStore(LEGACY_OFFLINE_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result as Array<{ id: string; [key: string]: unknown }>) || []);
        req.onerror = () => reject(req.error);
    });
    db.close();
    return rows;
}

describe('Offline articles SQLite storage (Action 6)', () => {
    let fakeIdb: IDBFactory;
    const dbName = 'BanglaNews_Test_Offline';

    const configureForDb = () => {
        configureDatabase({
            forceBackend: 'sql.js',
            sqlJsOptions: {
                idbName: dbName,
                indexedDBFactory: fakeIdb,
            },
        });
    };

    beforeEach(async () => {
        await resetDatabaseForTests();
        fakeIdb = new IDBFactory();
        configureForDb();
    });

    afterEach(async () => {
        await resetDatabaseForTests();
    });

    it('supports save, update timestamp, newest-first listing, existence check, removal, and persistence after reopen', async () => {
        await saveOfflineArticleInDb(
            { id: 'o1', title: 'First', content: 'Body 1', image: 'https://example.com/1.jpg' },
            { savedAt: 1000 }
        );
        await saveOfflineArticleInDb(
            { id: 'o2', title: 'Second', content: 'Body 2', contentHtml: '<p>Body 2</p>' },
            { savedAt: 2000 }
        );

        expect(await isArticleSaved('o1')).toBe(true);
        expect(await isArticleSaved('o-missing')).toBe(false);

        const list = await getOfflineArticles();
        expect(list.map((a) => a.id)).toEqual(['o2', 'o1']);
        expect(list[0].contentHtml).toBe('<p>Body 2</p>');
        expect(list[1].image).toBe('https://example.com/1.jpg');

        // Updating o1 via saveForOffline bumps savedAt so o1 becomes newest
        await saveForOffline({ id: 'o1', title: 'First Updated', content: 'Body 1 Updated' });
        const updatedList = await getOfflineArticles();
        expect(updatedList[0].id).toBe('o1');
        expect(updatedList[0].title).toBe('First Updated');

        // Close and reopen adapter to verify offline persistence after restart
        await closeDatabase();
        configureForDb();

        const reloaded = await getOfflineArticles();
        expect(reloaded.map((a) => a.id)).toEqual(['o1', 'o2']);

        // Remove o2
        await removeOfflineArticle('o2');
        expect(await isArticleSaved('o2')).toBe(false);
        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['o1']);
    });

    it('replaceOfflineArticles is atomic and preserves prior saved set on failure', async () => {
        await saveOfflineArticleInDb({ id: 'keep-1', title: 'Keep 1' }, { savedAt: 1000 });
        await saveOfflineArticleInDb({ id: 'keep-2', title: 'Keep 2' }, { savedAt: 2000 });

        // Invalid entry rejects and preserves keep-1 and keep-2
        await expect(
            replaceOfflineArticles([
                { id: 'new-1', title: 'Valid' },
                { id: '', title: 'Invalid empty id' },
            ])
        ).rejects.toThrow();

        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['keep-2', 'keep-1']);

        // Valid replacement swaps atomically
        await replaceOfflineArticles([
            { id: 'r1', title: 'Replaced 1', savedAt: 3000 },
            { id: 'r2', title: 'Replaced 2', savedAt: 4000 },
        ]);
        expect((await getOfflineArticles()).map((a) => a.id)).toEqual(['r2', 'r1']);
    });

    it('migrates legacy IndexedDB offline articles once, preserves legacy store, and retries cleanly after failure', async () => {
        await seedLegacyIndexedDb(fakeIdb, [
            { id: 'leg-1', title: 'Legacy 1', content: 'Legacy body 1', savedAt: 5000 },
            { id: 'leg-2', title: 'Legacy 2', content: 'Legacy body 2', savedAt: 6000 },
        ]);

        // Simulate SQLite failure during first migration attempt
        const db = await getDatabase();
        const origTx = db.transaction;
        db.transaction = async () => {
            throw new Error('simulated sqlite write failure');
        };

        try {
            await expect(
                migrateLegacyOfflineArticlesOnce({ indexedDBFactory: fakeIdb })
            ).rejects.toThrow('simulated sqlite write failure');
        } finally {
            db.transaction = origTx;
        }

        // Legacy IndexedDB records must remain completely intact
        const legacyAfterFail = await readLegacyIndexedDb(fakeIdb);
        expect(legacyAfterFail.map((a) => a.id).sort()).toEqual(['leg-1', 'leg-2']);
        expect(await getOfflineArticles()).toEqual([]);

        // Retry migration succeeds
        const res = await migrateLegacyOfflineArticlesOnce({ indexedDBFactory: fakeIdb });
        expect(res).toEqual({ migrated: true, alreadyCompleted: false, importedCount: 2 });

        const migrated = await getOfflineArticles();
        expect(migrated.map((a) => a.id)).toEqual(['leg-2', 'leg-1']);

        // Legacy IndexedDB store is still preserved until Action 8
        const legacyAfterSuccess = await readLegacyIndexedDb(fakeIdb);
        expect(legacyAfterSuccess).toHaveLength(2);

        // Subsequent startup does not re-migrate
        const second = await migrateLegacyOfflineArticlesOnce({ indexedDBFactory: fakeIdb });
        expect(second.alreadyCompleted).toBe(true);
    });
});
