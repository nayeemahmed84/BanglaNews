import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
    invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
    backup,
    execute,
    healthCheck,
    initDatabase,
    migrate,
    migrationStatus,
    rollback,
    select,
    toJsonValue,
    transaction,
} from './pooledDb.js';

describe('pooledDb Tauri IPC service', () => {
    beforeEach(() => {
        invokeMock.mockReset();
    });

    it('initializes database with optional pool config', async () => {
        invokeMock.mockResolvedValueOnce('Database initialized');
        await initDatabase('banglanews.db', { maxConnections: 8, enableWal: true });
        expect(invokeMock).toHaveBeenCalledWith('db_init', {
            dbName: 'banglanews.db',
            config: { maxConnections: 8, enableWal: true },
        });
    });

    it('serializes Date, bigint, and undefined params in execute and select', async () => {
        const dt = new Date('2026-12-01T12:00:00.000Z');
        invokeMock.mockResolvedValueOnce({ rowsAffected: 1, lastInsertId: 42 });

        const res = await execute('INSERT INTO t VALUES (?, ?, ?)', [dt, 123n, undefined]);
        expect(res).toEqual({ rowsAffected: 1, lastInsertId: 42 });
        expect(invokeMock).toHaveBeenCalledWith('db_execute', {
            sql: 'INSERT INTO t VALUES (?, ?, ?)',
            params: ['2026-12-01T12:00:00.000Z', '123', null],
        });

        invokeMock.mockResolvedValueOnce([{ id: 1, title: 'News' }]);
        const rows = await select<{ id: number; title: string }>('SELECT * FROM t WHERE id = ?', [1]);
        expect(rows).toEqual([{ id: 1, title: 'News' }]);
        expect(invokeMock).toHaveBeenCalledWith('db_select', {
            sql: 'SELECT * FROM t WHERE id = ?',
            params: [1],
        });
    });

    it('invokes atomic transaction with savepoints', async () => {
        invokeMock.mockResolvedValueOnce([
            { rowsAffected: 1, lastInsertId: 1 },
            { rowsAffected: 1, lastInsertId: 2 },
        ]);

        const results = await transaction([
            { sql: 'INSERT INTO a VALUES (?)', params: [1], savepoint: 'sp1' },
            { sql: 'INSERT INTO b VALUES (?)', params: [2] },
        ]);

        expect(results).toHaveLength(2);
        expect(invokeMock).toHaveBeenCalledWith('db_transaction', {
            statements: [
                { sql: 'INSERT INTO a VALUES (?)', params: [1], savepoint: 'sp1' },
                { sql: 'INSERT INTO b VALUES (?)', params: [2], savepoint: null },
            ],
        });
    });

    it('invokes healthCheck, backup, migrate, rollback, and migrationStatus', async () => {
        invokeMock
            .mockResolvedValueOnce({
                healthy: true,
                latencyMs: 2,
                poolSize: 4,
                idleConnections: 3,
                totalQueries: 100,
                cacheHitRate: 0.92,
                avgQueryTimeMs: 1.5,
            })
            .mockResolvedValueOnce('Backup completed')
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce({
                currentVersion: 7,
                applied: [],
                pending: [],
                dirty: false,
            });

        const health = await healthCheck();
        expect(health.healthy).toBe(true);
        expect(health.cacheHitRate).toBe(0.92);

        await backup('/tmp/backup.db');
        expect(invokeMock).toHaveBeenCalledWith('db_backup', { destPath: '/tmp/backup.db' });

        await migrate();
        expect(invokeMock).toHaveBeenCalledWith('db_migrate');

        await rollback(2);
        expect(invokeMock).toHaveBeenCalledWith('db_rollback', { targetVersion: 2 });

        const status = await migrationStatus();
        expect(status.currentVersion).toBe(7);
        expect(toJsonValue(undefined)).toBeNull();
    });
});
