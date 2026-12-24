import initSqlJs, { type SqlJsDatabase, type SqlJsStatic, type Statement } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { DatabaseError } from './errors.js';
import { IndexedDbImageStore } from './idbImageStore.js';
import type {
    DatabaseAdapter,
    DatabaseTransaction,
    ExecuteResult,
    SqlJsAdapterOptions,
    SqlParam,
    SqlRow,
    SqlValue,
} from './types.js';

let sqlJsModulePromise: Promise<SqlJsStatic> | null = null;

async function loadSqlJsModule(customInitSqlJs: (() => Promise<SqlJsStatic>) | null = null): Promise<SqlJsStatic> {
    if (customInitSqlJs) {
        return customInitSqlJs();
    }
    if (!sqlJsModulePromise) {
        sqlJsModulePromise = (async () => {
            // In Node/Vitest, jsdom cannot fetch Vite's /@fs/ or /node_modules/ URLs cleanly,
            // whereas sql.js loads sql-wasm.wasm from its dist folder when locateFile isn't overridden
            // or when given the resolved file path. In browsers, always use the locally bundled Vite URL.
            const maybeProcess = (globalThis as { process?: { versions?: { node?: string } } }).process;
            const isVitestOrNode =
                typeof maybeProcess !== 'undefined' &&
                Boolean(maybeProcess.versions?.node);

            if (isVitestOrNode) {
                return initSqlJs();
            }

            return initSqlJs({
                locateFile: () => sqlWasmUrl,
            });
        })().catch((err: unknown) => {
            sqlJsModulePromise = null;
            throw new DatabaseError(
                'Failed to initialize SQLite WebAssembly runtime (sql.js).',
                { code: 'DB_WASM_INIT_FAILED', cause: err }
            );
        });
    }
    return sqlJsModulePromise;
}

function normalizeParams(params?: readonly SqlParam[]): SqlValue[] | undefined {
    if (params == null || params.length === 0) {
        return undefined;
    }
    return params.map((value) => (value === undefined ? null : value));
}

function getErrorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

function runSelectOnDb<T extends SqlRow = SqlRow>(
    db: SqlJsDatabase,
    sql: string,
    params: readonly SqlParam[] = []
): T[] {
    let stmt: Statement | undefined;
    try {
        stmt = db.prepare(sql);
        const bound = normalizeParams(params);
        if (bound !== undefined) {
            stmt.bind(bound);
        }
        const rows: T[] = [];
        while (stmt.step()) {
            rows.push(stmt.getAsObject() as T);
        }
        return rows;
    } catch (err) {
        throw new DatabaseError(`SQLite select failed: ${getErrorMessage(err)}`, {
            code: 'DB_QUERY_FAILED',
            cause: err,
        });
    } finally {
        if (stmt) {
            stmt.free();
        }
    }
}

function runExecuteOnDb(
    db: SqlJsDatabase,
    sql: string,
    params: readonly SqlParam[] = []
): ExecuteResult {
    try {
        const bound = normalizeParams(params);
        if (bound !== undefined) {
            db.run(sql, bound);
        } else {
            db.run(sql);
        }
        const rowsAffected = typeof db.getRowsModified === 'function' ? db.getRowsModified() : 0;
        let lastInsertId: number | undefined;
        const idRows = runSelectOnDb<{ id: unknown }>(db, 'SELECT last_insert_rowid() AS id');
        if (idRows.length > 0 && idRows[0].id != null) {
            lastInsertId = Number(idRows[0].id);
        }
        return { rowsAffected, lastInsertId };
    } catch (err) {
        if (err instanceof DatabaseError) {
            throw err;
        }
        throw new DatabaseError(`SQLite execute failed: ${getErrorMessage(err)}`, {
            code: 'DB_EXECUTE_FAILED',
            cause: err,
        });
    }
}

/**
 * Browser SQLite adapter backed by sql.js and a single IndexedDB binary image.
 * All operations are serialized through a single queue/mutex so uncommitted
 * transactions are never observed and writes are persisted atomically.
 */
export async function createSqlJsAdapter(options: SqlJsAdapterOptions = {}): Promise<DatabaseAdapter> {
    const imageStore =
        options.imageStore ??
        new IndexedDbImageStore({
            dbName: options.idbName,
            storeName: options.idbStoreName,
            key: options.idbKey,
            indexedDBFactory: options.indexedDBFactory,
        });

    // Fail fast if IndexedDB persistence cannot be opened; never fall back to memory-only.
    await imageStore.open();
    const existingBytes = await imageStore.readImage();
    const SQL = await loadSqlJsModule(options.initSqlJs ?? null);

    let db: SqlJsDatabase | null = existingBytes ? new SQL.Database(existingBytes) : new SQL.Database();
    db.run('PRAGMA foreign_keys = ON;');

    // If this is a brand-new database, persist the initial image to verify write capability.
    if (!existingBytes) {
        try {
            await imageStore.writeImage(db.export());
        } catch (err) {
            db.close();
            await imageStore.close();
            throw err;
        }
    }

    let closed = false;
    let queueTail: Promise<unknown> = Promise.resolve();

    function ensureOpen(): SqlJsDatabase {
        if (closed || !db) {
            throw new DatabaseError('SQLite database adapter is closed.', {
                code: 'DB_CLOSED',
            });
        }
        return db;
    }

    function enqueue<T>(task: () => Promise<T>): Promise<T> {
        const run = queueTail.then(task, task);
        queueTail = run.catch(() => {});
        return run;
    }

    async function reloadLastPersistedImage(): Promise<void> {
        if (db) {
            try {
                db.close();
            } catch {
                // Ignore close error on already-tainted instance
            }
            db = null;
        }
        const persisted = await imageStore.readImage();
        db = persisted ? new SQL.Database(persisted) : new SQL.Database();
        db.run('PRAGMA foreign_keys = ON;');
    }

    async function runTransactionInternal<T>(fn: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
        const activeDb = ensureOpen();
        let inTx = false;
        let committed = false;

        const tx: DatabaseTransaction = {
            select: async <R extends SqlRow = SqlRow>(sql: string, params: readonly SqlParam[] = []) => {
                const currentDb = ensureOpen();
                return runSelectOnDb<R>(currentDb, sql, params);
            },
            execute: async (sql: string, params: readonly SqlParam[] = []) => {
                const currentDb = ensureOpen();
                return runExecuteOnDb(currentDb, sql, params);
            },
        };

        try {
            activeDb.run('BEGIN');
            inTx = true;
            const result = await fn(tx);
            activeDb.run('COMMIT');
            inTx = false;
            committed = true;

            const exported = activeDb.export();
            await imageStore.writeImage(exported);
            return result;
        } catch (err) {
            if (inTx && db) {
                try {
                    db.run('ROLLBACK');
                } catch {
                    // SQLite may have already rolled back on certain constraint/fatal errors
                }
            }
            if (committed) {
                // In-memory SQLite committed, but IndexedDB persistence failed.
                // Discard the live instance and reload the last persisted image before
                // accepting any subsequent operation.
                try {
                    await reloadLastPersistedImage();
                } catch (reloadErr) {
                    throw new DatabaseError(
                        'SQLite persistence failed and reloading the last persisted database image also failed.',
                        { code: 'DB_RECOVERY_FAILED', cause: reloadErr }
                    );
                }
            }
            throw err;
        }
    }

    const adapter: DatabaseAdapter = {
        backend: 'sql.js',

        async select<T extends SqlRow = SqlRow>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
            return enqueue(async () => {
                const activeDb = ensureOpen();
                return runSelectOnDb<T>(activeDb, sql, params);
            });
        },

        async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecuteResult> {
            return enqueue(async () => {
                // SQLite forbids VACUUM inside an explicit BEGIN/COMMIT transaction
                if (/^\s*VACUUM\b/i.test(sql)) {
                    const activeDb = ensureOpen();
                    const result = runExecuteOnDb(activeDb, sql, params);
                    const exported = activeDb.export();
                    await imageStore.writeImage(exported);
                    return result;
                }
                return runTransactionInternal(async (tx) => tx.execute(sql, params));
            });
        },

        async transaction<T>(fn: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
            if (typeof fn !== 'function') {
                throw new DatabaseError('transaction() requires a callback function.', {
                    code: 'DB_INVALID_ARGUMENT',
                });
            }
            return enqueue(async () => runTransactionInternal(fn));
        },

        async getSchemaVersion(): Promise<number> {
            const rows = await adapter.select('PRAGMA user_version');
            if (!rows.length) return 0;
            const firstVal = Object.values(rows[0])[0];
            return Number(firstVal) || 0;
        },

        async close(): Promise<void> {
            return enqueue(async () => {
                if (closed) return;
                closed = true;
                if (db) {
                    db.close();
                    db = null;
                }
                await imageStore.close();
            });
        },
    };

    return adapter;
}
