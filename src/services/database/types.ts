import type { SqlJsStatic } from 'sql.js';
import type { DatabaseError } from './errors.js';

export type SqlValue = string | number | Uint8Array | null;
export type SqlParam = SqlValue | undefined;
export type SqlRow = Record<string, unknown>;

export type DatabaseBackend = 'sql.js' | 'tauri-sql';

export interface ExecuteResult {
    rowsAffected: number;
    lastInsertId?: number;
}

export interface DatabaseTransaction {
    select<T extends SqlRow = SqlRow>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
    execute(sql: string, params?: readonly SqlParam[]): Promise<ExecuteResult>;
}

export interface DatabaseAdapter {
    readonly backend: DatabaseBackend;
    select<T extends SqlRow = SqlRow>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
    execute(sql: string, params?: readonly SqlParam[]): Promise<ExecuteResult>;
    transaction<T>(fn: (tx: DatabaseTransaction) => Promise<T>): Promise<T>;
    getSchemaVersion(): Promise<number>;
    close(): Promise<void>;
}

export interface MigrationDefinition {
    readonly version: number;
    readonly name: string;
    readonly sql: string;
}

export interface MigrationResult {
    fromVersion: number;
    toVersion: number;
    appliedCount: number;
}

export interface ImageStore {
    open(): Promise<IDBDatabase>;
    readImage(): Promise<Uint8Array | null>;
    writeImage(bytes: Uint8Array): Promise<void>;
    close(): Promise<void>;
}

export interface IndexedDbImageStoreOptions {
    dbName?: string;
    storeName?: string;
    key?: string;
    indexedDBFactory?: IDBFactory | null;
}

export interface SqlJsAdapterOptions {
    imageStore?: ImageStore;
    idbName?: string;
    idbStoreName?: string;
    idbKey?: string;
    indexedDBFactory?: IDBFactory | null;
    initSqlJs?: (() => Promise<SqlJsStatic>) | null;
}

export interface TauriRawDatabase {
    execute(query: string, bindValues?: SqlValue[]): Promise<{ rowsAffected?: number; lastInsertId?: number }>;
    select(query: string, bindValues?: SqlValue[]): Promise<SqlRow[]>;
    close(): Promise<unknown>;
}

export interface TauriSqlAdapterOptions {
    dbUrl?: string;
    loadDatabase?: (dbUrl: string) => Promise<TauriRawDatabase>;
}

export interface DatabaseInitOptions {
    forceBackend?: DatabaseBackend | string;
    sqlJsOptions?: SqlJsAdapterOptions;
    tauriOptions?: TauriSqlAdapterOptions;
    skipMigrations?: boolean;
    migrations?: readonly MigrationDefinition[];
}

export interface DatabaseHealth {
    ready: boolean;
    backend: DatabaseBackend | null;
    schemaVersion: number | null;
    error: DatabaseError | null;
}

export interface StorageLike {
    getItem(key: string): string | null;
    removeItem?(key: string): void;
}

export interface IndexedDBFactoryLike {
    open(name: string, version?: number): IDBOpenDBRequest;
    databases?: () => Promise<IDBDatabaseInfo[]>;
    deleteDatabase?: (name: string) => IDBOpenDBRequest;
}
