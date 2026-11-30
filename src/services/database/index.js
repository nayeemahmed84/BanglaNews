import { createSqlJsAdapter } from './sqlJsAdapter.js';
import { createTauriSqlAdapter } from './tauriSqlAdapter.js';
import { DatabaseError } from './errors.js';
import { runMigrations } from './migrator.js';
import { LATEST_SCHEMA_VERSION } from './migrations/index.js';

export { DatabaseError } from './errors.js';
export { LATEST_SCHEMA_VERSION } from './migrations/index.js';
export { runMigrations } from './migrator.js';

let databasePromise = null;
let databaseInstance = null;
let lastInitError = null;
let customInitOptions = null;

/**
 * Internal runtime detection — feature code must never inspect __TAURI_INTERNALS__ directly.
 */
function isTauriRuntime() {
    return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

/**
 * Configures optional overrides for testing (custom adapter factory or IDB options).
 * Must be called before getDatabase() or after resetDatabaseForTests().
 */
export function configureDatabase(options = null) {
    customInitOptions = options;
}

/**
 * Single-flight database initialization. All callers share the same promise so
 * connections are never duplicated and schema setup never races.
 */
export function getDatabase() {
    if (!databasePromise) {
        lastInitError = null;
        databasePromise = (async () => {
            const opts = customInitOptions || {};
            const useTauri =
                typeof opts.forceBackend === 'string'
                    ? opts.forceBackend === 'tauri-sql'
                    : isTauriRuntime();

            const adapter = useTauri
                ? await createTauriSqlAdapter(opts.tauriOptions)
                : await createSqlJsAdapter(opts.sqlJsOptions);

            if (!opts.skipMigrations) {
                try {
                    await runMigrations(adapter, opts.migrations);
                } catch (err) {
                    try {
                        await adapter.close();
                    } catch {
                        // ignore close error during failed migration cleanup
                    }
                    throw err;
                }
            }

            const schemaVersion = await adapter.getSchemaVersion();
            databaseInstance = adapter;
            // Log backend and schema version only — never row contents.
            console.info(`[SQLite] Initialized backend=${adapter.backend} schemaVersion=${schemaVersion}`);
            return adapter;
        })().catch((err) => {
            databasePromise = null;
            databaseInstance = null;
            lastInitError = err instanceof DatabaseError ? err : new DatabaseError(err?.message || 'Database initialization failed.', { code: 'DB_INIT_FAILED', cause: err });
            throw lastInitError;
        });
    }
    return databasePromise;
}

/**
 * Health/readiness check suitable for startup gating and tests.
 */
export async function getDatabaseHealth() {
    try {
        const db = await getDatabase();
        const rows = await db.select('SELECT 1 AS ok');
        const schemaVersion = await db.getSchemaVersion();
        const ready = rows.length === 1 && Number(rows[0].ok) === 1;
        return {
            ready,
            backend: db.backend,
            schemaVersion,
            error: null,
        };
    } catch (err) {
        return {
            ready: false,
            backend: databaseInstance?.backend ?? null,
            schemaVersion: null,
            error: err instanceof DatabaseError ? err : new DatabaseError(err?.message || 'Database health check failed.', { code: 'DB_HEALTH_FAILED', cause: err }),
        };
    }
}

export async function closeDatabase() {
    const pending = databasePromise;
    databasePromise = null;
    const instance = databaseInstance;
    databaseInstance = null;
    lastInitError = null;

    if (instance) {
        await instance.close();
        return;
    }
    if (pending) {
        try {
            const resolved = await pending;
            await resolved.close();
        } catch {
            // Initialization had already failed; nothing to close.
        }
    }
}

export async function resetDatabaseForTests() {
    await closeDatabase();
    customInitOptions = null;
}
