import m001InitialSchema from './001_initial_schema.sql?raw';
import m002BoilerplateFingerprints from './002_boilerplate_fingerprints.sql?raw';

export const MIGRATIONS = Object.freeze([
    Object.freeze({
        version: 1,
        name: '001_initial_schema',
        sql: m001InitialSchema,
    }),
    Object.freeze({
        version: 2,
        name: '002_boilerplate_fingerprints',
        sql: m002BoilerplateFingerprints,
    }),
]);

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
