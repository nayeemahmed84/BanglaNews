declare module 'sql.js' {
    export type BindParams =
        | (number | string | Uint8Array | null)[]
        | Record<string, number | string | Uint8Array | null>;

    export interface Statement {
        bind(values?: BindParams): boolean;
        step(): boolean;
        getAsObject(params?: BindParams): Record<string, unknown>;
        free(): boolean;
    }

    export interface QueryExecResult {
        columns: string[];
        values: unknown[][];
    }

    export interface SqlJsDatabase {
        run(sql: string, params?: BindParams): SqlJsDatabase;
        exec(sql: string, params?: BindParams): QueryExecResult[];
        prepare(sql: string, params?: BindParams): Statement;
        getRowsModified(): number;
        export(): Uint8Array;
        close(): void;
    }

    export interface SqlJsStatic {
        Database: new (data?: ArrayLike<number> | null) => SqlJsDatabase;
    }

    export interface SqlJsConfig {
        locateFile?: (file: string, prefix: string) => string;
    }

    export default function initSqlJs(config?: SqlJsConfig): Promise<SqlJsStatic>;
}
