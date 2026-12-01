import { IDBFactory } from 'fake-indexeddb';
import { configureDatabase, resetDatabaseForTests } from './index.js';

let testDbCounter = 0;

/**
 * Configures an isolated, deterministic browser SQLite database backed by
 * a fresh fake-indexeddb instance for Vitest tests.
 */
export async function setupTestDatabase(idbName: string | null = null): Promise<{ fakeIdb: IDBFactory; dbName: string }> {
    await resetDatabaseForTests();
    const fakeIdb = new IDBFactory();
    const dbName = idbName || `BanglaNews_Test_${++testDbCounter}`;
    configureDatabase({
        forceBackend: 'sql.js',
        sqlJsOptions: {
            idbName: dbName,
            indexedDBFactory: fakeIdb,
        },
    });
    return { fakeIdb, dbName };
}

export async function teardownTestDatabase(): Promise<void> {
    await resetDatabaseForTests();
}
