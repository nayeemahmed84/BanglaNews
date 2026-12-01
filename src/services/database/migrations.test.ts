import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import initSqlJs from 'sql.js';
import {
    getDatabase,
    getDatabaseHealth,
    configureDatabase,
    resetDatabaseForTests,
    LATEST_SCHEMA_VERSION,
    runMigrations,
    DatabaseError,
} from './index.js';
import { createSqlJsAdapter } from './sqlJsAdapter.js';
import { createTauriSqlAdapter } from './tauriSqlAdapter.js';
import { MIGRATIONS } from './migrations/index.js';
import { serializePayload, parsePayload } from './payload.js';
import type { SqlRow, SqlValue, TauriRawDatabase } from './types.js';

async function createMockTauriRawDb(): Promise<TauriRawDatabase> {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    const toPositional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');

    return {
        async execute(sql: string, params: SqlValue[] = []) {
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

describe('SQLite schema and migrations (Action 2)', () => {
    let fakeIdb: IDBFactory;

    beforeEach(async () => {
        await resetDatabaseForTests();
        fakeIdb = new IDBFactory();
    });

    afterEach(async () => {
        await resetDatabaseForTests();
    });

    it('migrates a fresh database to latest version with all required tables, indexes, and constraints', async () => {
        const adapter = await createSqlJsAdapter({
            idbName: 'BanglaNews_Test_Schema_Fresh',
            indexedDBFactory: fakeIdb,
        });

        try {
            expect(await adapter.getSchemaVersion()).toBe(0);
            const res = await runMigrations(adapter);
            expect(res).toEqual({
                fromVersion: 0,
                toVersion: LATEST_SCHEMA_VERSION,
                appliedCount: MIGRATIONS.length,
            });
            expect(await adapter.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);

            // Re-running is idempotent
            const res2 = await runMigrations(adapter);
            expect(res2).toEqual({
                fromVersion: LATEST_SCHEMA_VERSION,
                toVersion: LATEST_SCHEMA_VERSION,
                appliedCount: 0,
            });

            // Verify required tables exist
            const tables = (
                await adapter.select("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            ).map((r) => r.name);

            for (const requiredTable of [
                'articles',
                'bookmarks',
                'followed_topics',
                'image_cache',
                'offline_articles',
                'preferences',
                'reading_history',
                'summary_cache',
            ]) {
                expect(tables).toContain(requiredTable);
            }

            // Verify required indexes exist
            const indexes = (
                await adapter.select("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
            ).map((r) => r.name);

            for (const requiredIndex of [
                'idx_articles_pub_date',
                'idx_articles_source_id',
                'idx_articles_category',
                'idx_articles_last_seen_at',
                'idx_reading_history_date_key',
                'idx_image_cache_expires_at',
                'idx_image_cache_last_accessed',
                'idx_summary_cache_last_accessed',
                'idx_summary_cache_article_id',
            ]) {
                expect(indexes).toContain(requiredIndex);
            }

            // Verify uniqueness constraint on primary keys
            await adapter.execute(
                'INSERT INTO bookmarks (article_id, created_at) VALUES (?, ?)',
                ['art-1', 1000]
            );
            await expect(
                adapter.execute(
                    'INSERT INTO bookmarks (article_id, created_at) VALUES (?, ?)',
                    ['art-1', 2000]
                )
            ).rejects.toThrow(DatabaseError);

            // Verify user-owned rows survive deleting cached articles (no cascading FK delete)
            await adapter.execute(
                `INSERT INTO articles (id, title, fetched_at, last_seen_at, payload_json)
                 VALUES (?, ?, ?, ?, ?)`,
                ['art-1', 'Headline', 1000, 1000, serializePayload({ extra: true })]
            );
            await adapter.execute(
                'INSERT INTO reading_history (article_id, read_at, date_key, category, source, source_id) VALUES (?, ?, ?, ?, ?, ?)',
                ['art-1', '2026-11-30T10:00:00Z', '2026-11-30', 'national', 'Test', 'test']
            );
            await adapter.execute(
                'INSERT INTO offline_articles (article_id, saved_at, article_json) VALUES (?, ?, ?)',
                ['art-1', 1000, JSON.stringify({ id: 'art-1', title: 'Headline' })]
            );

            await adapter.execute('DELETE FROM articles WHERE id = ?', ['art-1']);

            expect(await adapter.select('SELECT article_id FROM bookmarks')).toEqual([{ article_id: 'art-1' }]);
            expect(await adapter.select('SELECT article_id FROM reading_history')).toEqual([{ article_id: 'art-1' }]);
            expect(await adapter.select('SELECT article_id FROM offline_articles')).toEqual([{ article_id: 'art-1' }]);
        } finally {
            await adapter.close();
        }
    });

    it('upgrades sequentially from prior versions and leaves version unchanged when a migration fails', async () => {
        const adapter = await createSqlJsAdapter({
            idbName: 'BanglaNews_Test_Schema_Upgrade',
            indexedDBFactory: fakeIdb,
        });

        try {
            // Start at latest built-in schema version
            await runMigrations(adapter, MIGRATIONS);
            expect(await adapter.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);

            // Upgrade from LATEST_SCHEMA_VERSION -> nextVer
            const nextVer = LATEST_SCHEMA_VERSION + 1;
            const brokenVer = LATEST_SCHEMA_VERSION + 2;
            const withNext = [
                ...MIGRATIONS,
                {
                    version: nextVer,
                    name: `00${nextVer}_add_test_table`,
                    sql: 'CREATE TABLE test_v_next (id TEXT PRIMARY KEY);',
                },
            ];
            const res = await runMigrations(adapter, withNext);
            expect(res).toEqual({ fromVersion: LATEST_SCHEMA_VERSION, toVersion: nextVer, appliedCount: 1 });
            expect(await adapter.getSchemaVersion()).toBe(nextVer);

            // Attempt broken migration: creates a table then hits invalid SQL
            const withBroken = [
                ...withNext,
                {
                    version: brokenVer,
                    name: `00${brokenVer}_broken`,
                    sql: 'CREATE TABLE should_rollback (id TEXT PRIMARY KEY); INVALID SQL SYNTAX HERE;',
                },
            ];

            await expect(runMigrations(adapter, withBroken)).rejects.toThrow(DatabaseError);

            // Version remains at nextVer and partial table was rolled back
            expect(await adapter.getSchemaVersion()).toBe(nextVer);
            const tables = (
                await adapter.select("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_rollback'")
            );
            expect(tables).toEqual([]);
        } finally {
            await adapter.close();
        }
    });

    it('rejects database readiness if a migration fails during getDatabase()', async () => {
        configureDatabase({
            forceBackend: 'sql.js',
            sqlJsOptions: {
                idbName: 'BanglaNews_Test_FailedMigrationInit',
                indexedDBFactory: fakeIdb,
            },
            migrations: [
                ...MIGRATIONS,
                {
                    version: 2,
                    name: '002_fail',
                    sql: 'THIS IS NOT VALID SQL;',
                },
            ],
        });

        await expect(getDatabase()).rejects.toThrow(DatabaseError);
        const health = await getDatabaseHealth();
        expect(health.ready).toBe(false);
        expect(health.error).toBeInstanceOf(DatabaseError);
    });

    it('runs the exact same migration SQL on both sql.js and mocked Tauri SQL adapters', async () => {
        const browserAdapter = await createSqlJsAdapter({
            idbName: 'BanglaNews_Test_Parity_Browser',
            indexedDBFactory: fakeIdb,
        });
        const tauriAdapter = await createTauriSqlAdapter({
            loadDatabase: async () => createMockTauriRawDb(),
        });

        try {
            const bRes = await runMigrations(browserAdapter);
            const tRes = await runMigrations(tauriAdapter);
            expect(bRes).toEqual(tRes);

            const bTables = (
                await browserAdapter.select("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            ).map((r) => r.name);
            const tTables = (
                await tauriAdapter.select("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            ).map((r) => r.name);
            expect(bTables).toEqual(tTables);
        } finally {
            await browserAdapter.close();
            await tauriAdapter.close();
        }
    });

    it('serializes and parses versioned payload_json safely', () => {
        const raw = serializePayload({ title: 'Test', tags: ['a'] });
        expect(parsePayload(raw)).toEqual({ _v: 1, title: 'Test', tags: ['a'] });
        expect(parsePayload('not-json', { fallback: { ok: false } })).toEqual({ ok: false });
        expect(() => parsePayload('not-json', { strict: true })).toThrow();
    });
});
