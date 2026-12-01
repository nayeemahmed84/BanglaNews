import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import initSqlJs from 'sql.js';
import {
    getDatabase,
    getDatabaseHealth,
    configureDatabase,
    resetDatabaseForTests,
    DatabaseError,
} from './index.js';
import { createSqlJsAdapter } from './sqlJsAdapter.js';
import { createTauriSqlAdapter, translatePositionalPlaceholders } from './tauriSqlAdapter.js';
import { IndexedDbImageStore } from './idbImageStore.js';
import { LATEST_SCHEMA_VERSION } from './migrations/index.js';
import type { DatabaseAdapter, SqlRow, SqlValue, TauriRawDatabase } from './types.js';

interface RecordedCall {
    type: 'execute' | 'select';
    sql: string;
    params: SqlValue[];
}

/**
 * Helper: builds an in-memory mock of @tauri-apps/plugin-sql backed by real sql.js
 * so smoke tests exercise actual SQL execution through the Tauri adapter's
 * placeholder translation and transaction protocol.
 */
async function createMockTauriRawDb(): Promise<TauriRawDatabase & { calls: RecordedCall[] }> {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    const calls: RecordedCall[] = [];

    const toPositional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');

    return {
        calls,
        async execute(sql: string, params: SqlValue[] = []) {
            calls.push({ type: 'execute', sql, params });
            const converted = toPositional(sql);
            if (params && params.length > 0) {
                raw.run(converted, params);
            } else {
                raw.run(converted);
            }
            return {
                rowsAffected: raw.getRowsModified(),
                lastInsertId: Number(raw.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0] ?? 0),
            };
        },
        async select(sql: string, params: SqlValue[] = []) {
            calls.push({ type: 'select', sql, params });
            const converted = toPositional(sql);
            const stmt = raw.prepare(converted);
            try {
                if (params && params.length > 0) {
                    stmt.bind(params);
                }
                const rows: SqlRow[] = [];
                while (stmt.step()) {
                    rows.push(stmt.getAsObject());
                }
                return rows;
            } finally {
                stmt.free();
            }
        },
        async close() {
            raw.close();
            return true;
        },
    };
}

describe('SQLite foundation (Action 1)', () => {
    let fakeIdb: IDBFactory;

    beforeEach(async () => {
        await resetDatabaseForTests();
        fakeIdb = new IDBFactory();
    });

    afterEach(async () => {
        await resetDatabaseForTests();
    });

    it('single-flight getDatabase() shares one promise and initializes only once', async () => {
        const initSpy = vi.fn(() => initSqlJs());
        configureDatabase({
            forceBackend: 'sql.js',
            sqlJsOptions: {
                idbName: 'BanglaNews_Test_SingleFlight',
                indexedDBFactory: fakeIdb,
                initSqlJs: initSpy,
            },
        });

        const p1 = getDatabase();
        const p2 = getDatabase();
        const p3 = getDatabase();

        expect(p1).toBe(p2);
        expect(p2).toBe(p3);

        const [db1, db2, db3] = await Promise.all([p1, p2, p3]);
        expect(db1).toBe(db2);
        expect(db2).toBe(db3);
        expect(initSpy).toHaveBeenCalledTimes(1);

        const health = await getDatabaseHealth();
        expect(health.ready).toBe(true);
        expect(health.backend).toBe('sql.js');
        expect(health.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
        expect(health.error).toBeNull();
    });

    it('rejects initialization with DatabaseError when IndexedDB is unavailable (no silent memory fallback)', async () => {
        const originalIndexedDB = globalThis.indexedDB;
        Object.defineProperty(globalThis, 'indexedDB', {
            value: undefined,
            configurable: true,
            writable: true,
        });

        try {
            configureDatabase({
                forceBackend: 'sql.js',
                sqlJsOptions: {
                    idbName: 'BanglaNews_Test_NoIdb',
                },
            });

            await expect(getDatabase()).rejects.toThrow(DatabaseError);
            const health = await getDatabaseHealth();
            expect(health.ready).toBe(false);
            expect(health.error).toBeInstanceOf(DatabaseError);
        } finally {
            Object.defineProperty(globalThis, 'indexedDB', {
                value: originalIndexedDB,
                configurable: true,
                writable: true,
            });
        }
    });

    it('rejects SQL syntax/constraint errors and rolls back failed transactions', async () => {
        const adapter = await createSqlJsAdapter({
            idbName: 'BanglaNews_Test_Rollback',
            indexedDBFactory: fakeIdb,
        });

        try {
            await adapter.execute('CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
            await adapter.execute('INSERT INTO items (id, name) VALUES (?, ?)', ['1', 'Initial']);

            // Invalid SQL rejects
            await expect(adapter.select('SELECT * FROM non_existent_table')).rejects.toThrow(DatabaseError);

            // Transaction that fails mid-way rolls back completely
            await expect(
                adapter.transaction(async (tx) => {
                    await tx.execute('INSERT INTO items (id, name) VALUES (?, ?)', ['2', 'Transient']);
                    // Violate NOT NULL constraint
                    await tx.execute('INSERT INTO items (id, name) VALUES (?, ?)', ['3', null]);
                })
            ).rejects.toThrow(DatabaseError);

            const rows = await adapter.select('SELECT id, name FROM items ORDER BY id');
            expect(rows).toEqual([{ id: '1', name: 'Initial' }]);
        } finally {
            await adapter.close();
        }
    });

    it('persists browser SQLite data across close and reopen via IndexedDB image store', async () => {
        const dbName = 'BanglaNews_Test_Persist';

        const first = await createSqlJsAdapter({
            idbName: dbName,
            indexedDBFactory: fakeIdb,
        });

        await first.transaction(async (tx) => {
            await tx.execute('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
            await tx.execute('INSERT INTO notes (id, body) VALUES (?, ?)', [1, 'বাংলা খবর']);
        });
        await first.close();

        const second = await createSqlJsAdapter({
            idbName: dbName,
            indexedDBFactory: fakeIdb,
        });

        try {
            const rows = await second.select('SELECT id, body FROM notes');
            expect(rows).toEqual([{ id: 1, body: 'বাংলা খবর' }]);
        } finally {
            await second.close();
        }
    });

    it('discards live DB and reloads last persisted image when IndexedDB write fails after SQLite commit', async () => {
        const store = new IndexedDbImageStore({
            dbName: 'BanglaNews_Test_PersistFailure',
            indexedDBFactory: fakeIdb,
        });

        const adapter = await createSqlJsAdapter({ imageStore: store });

        try {
            await adapter.execute('CREATE TABLE prefs (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
            await adapter.execute('INSERT INTO prefs (k, v) VALUES (?, ?)', ['theme', 'light']);

            // Simulate IndexedDB quota/write failure on the next persist
            const writeSpy = vi
                .spyOn(store, 'writeImage')
                .mockRejectedValueOnce(new DatabaseError('Quota exceeded', { code: 'DB_PERSIST_FAILED' }));

            await expect(
                adapter.execute('UPDATE prefs SET v = ? WHERE k = ?', ['dark', 'theme'])
            ).rejects.toThrow('Quota exceeded');

            expect(writeSpy).toHaveBeenCalledTimes(1);

            // Live adapter must have reloaded the last persisted image ('light', not 'dark')
            const rows = await adapter.select('SELECT k, v FROM prefs');
            expect(rows).toEqual([{ k: 'theme', v: 'light' }]);

            // Subsequent writes continue to work cleanly
            await adapter.execute('UPDATE prefs SET v = ? WHERE k = ?', ['sepia', 'theme']);
            const updated = await adapter.select('SELECT k, v FROM prefs');
            expect(updated).toEqual([{ k: 'theme', v: 'sepia' }]);
        } finally {
            await adapter.close();
        }
    });

    it('translates positional ? placeholders to $1, $2... while preserving literals and comments', () => {
        const sql = "SELECT 'what?' AS q, \"col?\" FROM t -- ? comment\n WHERE a = ? AND b = ? /* ? */";
        expect(translatePositionalPlaceholders(sql)).toBe(
            "SELECT 'what?' AS q, \"col?\" FROM t -- ? comment\n WHERE a = $1 AND b = $2 /* ? */"
        );
    });

    it('smoke test: runs identical create/insert/select transaction on both sql.js and mocked Tauri SQL adapters', async () => {
        const runSmokeTest = async (adapter: DatabaseAdapter) => {
            await adapter.transaction(async (tx) => {
                await tx.execute('CREATE TABLE smoke (id TEXT PRIMARY KEY, label TEXT NOT NULL, count INTEGER NOT NULL)');
                await tx.execute('INSERT INTO smoke (id, label, count) VALUES (?, ?, ?)', ['a', 'Alpha', 10]);
                await tx.execute('INSERT INTO smoke (id, label, count) VALUES (?, ?, ?)', ['b', 'Beta', 20]);
            });

            const rows = await adapter.select('SELECT id, label, count FROM smoke WHERE count >= ? ORDER BY id', [10]);
            expect(rows).toEqual([
                { id: 'a', label: 'Alpha', count: 10 },
                { id: 'b', label: 'Beta', count: 20 },
            ]);

            // Verify rollback on both backends
            await expect(
                adapter.transaction(async (tx) => {
                    await tx.execute('INSERT INTO smoke (id, label, count) VALUES (?, ?, ?)', ['c', 'Gamma', 30]);
                    throw new Error('forced rollback');
                })
            ).rejects.toThrow('forced rollback');

            const afterRollback = await adapter.select('SELECT id FROM smoke ORDER BY id');
            expect(afterRollback).toEqual([{ id: 'a' }, { id: 'b' }]);
        };

        const browserAdapter = await createSqlJsAdapter({
            idbName: 'BanglaNews_Test_Smoke_Browser',
            indexedDBFactory: fakeIdb,
        });
        try {
            expect(browserAdapter.backend).toBe('sql.js');
            await runSmokeTest(browserAdapter);
        } finally {
            await browserAdapter.close();
        }

        const mockTauriRaw = await createMockTauriRawDb();
        const tauriAdapter = await createTauriSqlAdapter({
            loadDatabase: async () => mockTauriRaw,
        });
        try {
            expect(tauriAdapter.backend).toBe('tauri-sql');
            await runSmokeTest(tauriAdapter);
        } finally {
            await tauriAdapter.close();
        }
    });

    it('preserves string IPC error messages in Tauri SQL adapter', async () => {
        const tauriAdapter = await createTauriSqlAdapter({
            loadDatabase: async () => ({
                async execute(sql) {
                    if (sql.startsWith('PRAGMA')) return { rowsAffected: 0, lastInsertId: 0 };
                    throw 'database is locked';
                },
                async select() {
                    throw 'no such table: missing';
                },
                async close() {
                    return true;
                },
            }),
        });

        try {
            await expect(tauriAdapter.execute('INSERT INTO t VALUES (1)')).rejects.toThrow(
                'SQLite execute failed: database is locked'
            );
            await expect(tauriAdapter.select('SELECT * FROM missing')).rejects.toThrow(
                'SQLite select failed: no such table: missing'
            );
        } finally {
            await tauriAdapter.close();
        }
    });
});
