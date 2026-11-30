import m001InitialSchema from './001_initial_schema.sql?raw';

export const MIGRATIONS = Object.freeze([
    Object.freeze({
        version: 1,
        name: '001_initial_schema',
        sql: m001InitialSchema,
    }),
]);

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
