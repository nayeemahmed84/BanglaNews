import { invoke } from '@tauri-apps/api/core';

export interface PoolConfig {
    maxConnections?: number;
    minConnections?: number;
    acquireTimeoutMs?: number;
    idleTimeoutMs?: number;
    maxLifetimeMs?: number;
    enableWal?: boolean;
    walCheckpointIntervalMs?: number;
    busyTimeoutMs?: number;
    foreignKeys?: boolean;
    statementCacheCapacity?: number;
}

export interface HealthStatus {
    healthy: boolean;
    latencyMs: number;
    poolSize: number;
    idleConnections: number;
    totalQueries: number;
    cacheHitRate: number;
    avgQueryTimeMs: number;
    failedQueries?: number;
}

export interface PooledExecuteResult {
    rowsAffected: number;
    lastInsertId: number;
}

export interface TransactionStatement {
    sql: string;
    params?: unknown[];
    savepoint?: string;
}

export interface MigrationInfo {
    version: number;
    name: string;
    appliedAt: number;
    checksum: string;
    executionTimeMs: number;
    rolledBack: boolean;
}

export interface MigrationStatus {
    currentVersion: number;
    applied: MigrationInfo[];
    pending: MigrationInfo[];
    dirty: boolean;
}

export async function initDatabase(
    dbName: string,
    config?: PoolConfig
): Promise<void> {
    await invoke<string>('db_init', { dbName, config: config ?? null });
}

export async function execute(
    sql: string,
    params: unknown[] = []
): Promise<PooledExecuteResult> {
    return invoke<PooledExecuteResult>('db_execute', {
        sql,
        params: params.map(toJsonValue),
    });
}

export async function select<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
): Promise<T[]> {
    const rows = await invoke<Record<string, unknown>[]>('db_select', {
        sql,
        params: params.map(toJsonValue),
    });
    return rows.map((row) => jsonToObject<T>(row));
}

export async function transaction(
    statements: TransactionStatement[]
): Promise<PooledExecuteResult[]> {
    return invoke<PooledExecuteResult[]>('db_transaction', {
        statements: statements.map((s) => ({
            sql: s.sql,
            params: (s.params ?? []).map(toJsonValue),
            savepoint: s.savepoint ?? null,
        })),
    });
}

export async function healthCheck(): Promise<HealthStatus> {
    return invoke<HealthStatus>('db_health_check');
}

export async function backup(destPath: string): Promise<void> {
    await invoke<string>('db_backup', { destPath });
}

export async function migrate(): Promise<MigrationInfo[]> {
    return invoke<MigrationInfo[]>('db_migrate');
}

export async function rollback(targetVersion: number): Promise<MigrationInfo[]> {
    return invoke<MigrationInfo[]>('db_rollback', { targetVersion });
}

export async function migrationStatus(): Promise<MigrationStatus> {
    return invoke<MigrationStatus>('db_migration_status');
}

export function toJsonValue(value: unknown): unknown {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'bigint') return value.toString();
    return value;
}

function jsonToObject<T>(obj: Record<string, unknown>): T {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
        result[key] = value;
    }
    return result as T;
}
