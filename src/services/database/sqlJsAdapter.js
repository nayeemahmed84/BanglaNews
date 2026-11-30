import initSqlJs from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { DatabaseError } from './errors.js';
import { IndexedDbImageStore } from './idbImageStore.js';

let sqlJsModulePromise = null;

async function loadSqlJsModule(customInitSqlJs = null) {
    if (customInitSqlJs) {
        return customInitSqlJs();
    }
    if (!sqlJsModulePromise) {
        sqlJsModulePromise = (async () => {
            // In Node/Vitest, jsdom cannot fetch Vite's /@fs/ or /node_modules/ URLs cleanly,
            // whereas sql.js loads sql-wasm.wasm from its dist folder when locateFile isn't overridden
            // or when given the resolved file path. In browsers, always use the locally bundled Vite URL.
            const isVitestOrNode =
                typeof globalThis.process !== 'undefined' &&
                Boolean(globalThis.process.versions?.node);

            if (isVitestOrNode) {
                return initSqlJs();
            }

            return initSqlJs({
                locateFile: () => sqlWasmUrl,
            });
        })().catch((err) => {
            sqlJsModulePromise = null;
            throw new DatabaseError(
                'Failed to initialize SQLite WebAssembly runtime (sql.js).',
                { code: 'DB_WASM_INIT_FAILED', cause: err }
            );
        });
    }
    return sqlJsModulePromise;
}

function normalizeParams(params) {
    if (params == null || params.length === 0) {
        return undefined;
    }
    return params.map((value) => (value === undefined ? null : value));
}

function runSelectOnDb(db, sql, params = []) {
    let stmt;
    try {
        stmt = db.prepare(sql);
        const bound = normalizeParams(params);
        if (bound !== undefined) {
            stmt.bind(bound);
        }
        const rows = [];
        while (stmt.step()) {
            rows.push(stmt.getAsObject());
        }
        return rows;
    } catch (err) {
        throw new DatabaseError(`SQLite select failed: ${err.message}`, {
            code: 'DB_QUERY_FAILED',
            cause: err,
        });
    } finally {
        if (stmt) {
            stmt.free();
        }
    }
}

function runExecuteOnDb(db, sql, params = []) {
    try {
        const bound = normalizeParams(params);
        if (bound !== undefined) {
            db.run(sql, bound);
        } else {
            db.run(sql);
        }
        const rowsAffected = typeof db.getRowsModified === 'function' ? db.getRowsModified() : 0;
        let lastInsertId;
        const idRows = runSelectOnDb(db, 'SELECT last_insert_rowid() AS id');
        if (idRows.length > 0 && idRows[0].id != null) {
            lastInsertId = Number(idRows[0].id);
        }
        return { rowsAffected, lastInsertId };
    } catch (err) {
        if (err instanceof DatabaseError) {
            throw err;
        }
        throw new DatabaseError(`SQLite execute failed: ${err.message}`, {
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
export async function createSqlJsAdapter(options = {}) {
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
    const SQL = await loadSqlJsModule(options.initSqlJs);

    let db = existingBytes ? new SQL.Database(existingBytes) : new SQL.Database();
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
    let queueTail = Promise.resolve();

    function ensureOpen() {
        if (closed || !db) {
            throw new DatabaseError('SQLite database adapter is closed.', {
                code: 'DB_CLOSED',
            });
        }
    }

    function enqueue(task) {
        const run = queueTail.then(task, task);
        queueTail = run.catch(() => {});
        return run;
    }

    async function reloadLastPersistedImage() {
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

    async function runTransactionInternal(fn) {
        ensureOpen();
        let inTx = false;
        let committed = false;

        const tx = {
            select: async (sql, params = []) => {
                ensureOpen();
                return runSelectOnDb(db, sql, params);
            },
            execute: async (sql, params = []) => {
                ensureOpen();
                return runExecuteOnDb(db, sql, params);
            },
        };

        try {
            db.run('BEGIN');
            inTx = true;
            const result = await fn(tx);
            db.run('COMMIT');
            inTx = false;
            committed = true;

            const exported = db.export();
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

    return {
        backend: 'sql.js',

        async select(sql, params = []) {
            return enqueue(async () => {
                ensureOpen();
                return runSelectOnDb(db, sql, params);
            });
        },

        async execute(sql, params = []) {
            return enqueue(async () => {
                return runTransactionInternal(async (tx) => tx.execute(sql, params));
            });
        },

        async transaction(fn) {
            if (typeof fn !== 'function') {
                throw new DatabaseError('transaction() requires a callback function.', {
                    code: 'DB_INVALID_ARGUMENT',
                });
            }
            return enqueue(async () => runTransactionInternal(fn));
        },

        async getSchemaVersion() {
            const rows = await this.select('PRAGMA user_version');
            if (!rows.length) return 0;
            const firstVal = Object.values(rows[0])[0];
            return Number(firstVal) || 0;
        },

        async close() {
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
}
