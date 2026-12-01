import { DatabaseError } from './errors.js';

export const TAURI_DB_URL = 'sqlite:banglanews.db';

/**
 * Translates standard SQLite positional `?` placeholders into `$1`, `$2`, ...
 * required by @tauri-apps/plugin-sql, while ignoring string literals and comments.
 */
export function translatePositionalPlaceholders(sql) {
    let index = 0;
    let result = '';
    let i = 0;
    const len = sql.length;

    while (i < len) {
        const ch = sql[i];
        const next = i + 1 < len ? sql[i + 1] : '';

        // Single-quoted string literal
        if (ch === "'") {
            result += ch;
            i += 1;
            while (i < len) {
                result += sql[i];
                if (sql[i] === "'") {
                    if (i + 1 < len && sql[i + 1] === "'") {
                        result += sql[i + 1];
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Double-quoted identifier
        if (ch === '"') {
            result += ch;
            i += 1;
            while (i < len) {
                result += sql[i];
                if (sql[i] === '"') {
                    if (i + 1 < len && sql[i + 1] === '"') {
                        result += sql[i + 1];
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Line comment --
        if (ch === '-' && next === '-') {
            while (i < len && sql[i] !== '\n') {
                result += sql[i];
                i += 1;
            }
            continue;
        }

        // Block comment /* ... */
        if (ch === '/' && next === '*') {
            result += '/*';
            i += 2;
            while (i < len) {
                if (sql[i] === '*' && i + 1 < len && sql[i + 1] === '/') {
                    result += '*/';
                    i += 2;
                    break;
                }
                result += sql[i];
                i += 1;
            }
            continue;
        }

        if (ch === '?') {
            index += 1;
            result += `$${index}`;
            i += 1;
            continue;
        }

        result += ch;
        i += 1;
    }

    return result;
}

function normalizeParams(params) {
    if (params == null || params.length === 0) {
        return [];
    }
    return params.map((value) => (value === undefined ? null : value));
}

function formatErrorDetail(err) {
    if (err instanceof Error && err.message) {
        return err.message;
    }
    if (typeof err === 'string' && err.length > 0) {
        return err;
    }
    if (err && typeof err === 'object' && typeof err.message === 'string' && err.message.length > 0) {
        return err.message;
    }
    return String(err || 'unknown error');
}

async function defaultLoadTauriDatabase(dbUrl) {
    const { invoke } = await import('@tauri-apps/api/core');
    const openedDb = await invoke('sqlite_open', { db: dbUrl });
    return {
        execute(query, bindValues = []) {
            return invoke('sqlite_execute', {
                db: openedDb,
                query,
                values: bindValues ?? [],
            });
        },
        select(query, bindValues = []) {
            return invoke('sqlite_select', {
                db: openedDb,
                query,
                values: bindValues ?? [],
            });
        },
        close() {
            return invoke('sqlite_close', { db: openedDb });
        },
    };
}

/**
 * Tauri desktop SQLite adapter backed by the app's single-connection Rust SQLite
 * commands (so BEGIN IMMEDIATE / COMMIT / ROLLBACK always run on one connection).
 * Serializes transactions and writes so statements cannot interleave.
 */
export async function createTauriSqlAdapter(options = {}) {
    const dbUrl = options.dbUrl ?? TAURI_DB_URL;
    const loader = options.loadDatabase ?? defaultLoadTauriDatabase;

    let rawDb;
    try {
        rawDb = await loader(dbUrl);
    } catch (err) {
        throw new DatabaseError(
            `Failed to open Tauri SQLite database (${dbUrl}).`,
            { code: 'DB_INIT_FAILED', cause: err }
        );
    }

    try {
        await rawDb.execute('PRAGMA foreign_keys = ON');
        await rawDb.execute('PRAGMA busy_timeout = 5000');
        await rawDb.execute('PRAGMA journal_mode = WAL');
    } catch (err) {
        try {
            await rawDb.close();
        } catch {
            // ignore close error
        }
        const detail = formatErrorDetail(err);
        throw new DatabaseError(`Failed to configure Tauri SQLite pragmas: ${detail}`, {
            code: 'DB_INIT_FAILED',
            cause: err,
        });
    }

    let closed = false;
    let queueTail = Promise.resolve();

    function ensureOpen() {
        if (closed || !rawDb) {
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

    async function execRaw(sql, params = []) {
        ensureOpen();
        const translated = translatePositionalPlaceholders(sql);
        const bound = normalizeParams(params);
        try {
            const res = await rawDb.execute(translated, bound);
            return {
                rowsAffected: res?.rowsAffected ?? 0,
                lastInsertId: res?.lastInsertId,
            };
        } catch (err) {
            throw new DatabaseError(`SQLite execute failed: ${formatErrorDetail(err)}`, {
                code: 'DB_EXECUTE_FAILED',
                cause: err,
            });
        }
    }

    async function selectRaw(sql, params = []) {
        ensureOpen();
        const translated = translatePositionalPlaceholders(sql);
        const bound = normalizeParams(params);
        try {
            const rows = await rawDb.select(translated, bound);
            return Array.isArray(rows) ? rows : [];
        } catch (err) {
            throw new DatabaseError(`SQLite select failed: ${formatErrorDetail(err)}`, {
                code: 'DB_QUERY_FAILED',
                cause: err,
            });
        }
    }

    return {
        backend: 'tauri-sql',

        async select(sql, params = []) {
            return enqueue(async () => selectRaw(sql, params));
        },

        async execute(sql, params = []) {
            return enqueue(async () => execRaw(sql, params));
        },

        async transaction(fn) {
            if (typeof fn !== 'function') {
                throw new DatabaseError('transaction() requires a callback function.', {
                    code: 'DB_INVALID_ARGUMENT',
                });
            }
            return enqueue(async () => {
                ensureOpen();
                let inTx = false;
                const tx = {
                    select: (sql, params = []) => selectRaw(sql, params),
                    execute: (sql, params = []) => execRaw(sql, params),
                };
                try {
                    await rawDb.execute('BEGIN IMMEDIATE');
                    inTx = true;
                    const result = await fn(tx);
                    await rawDb.execute('COMMIT');
                    inTx = false;
                    return result;
                } catch (err) {
                    if (inTx) {
                        try {
                            await rawDb.execute('ROLLBACK');
                        } catch {
                            // Ignore rollback error if transaction already aborted
                        }
                    }
                    throw err;
                }
            });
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
                if (rawDb && typeof rawDb.close === 'function') {
                    await rawDb.close();
                }
                rawDb = null;
            });
        },
    };
}
