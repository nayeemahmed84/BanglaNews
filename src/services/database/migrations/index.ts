import m001InitialSchema from './001_initial_schema.sql?raw';
import m002BoilerplateFingerprints from './002_boilerplate_fingerprints.sql?raw';
import m003FtsSearch from './003_fts_search.sql?raw';
import m005AddIndexesAndConstraints from './005_add_indexes_and_constraints.sql?raw';
import m006UserPreferencesV2 from './006_user_preferences_v2.sql?raw';
import m007ReadingSessions from './007_reading_sessions.sql?raw';
import m008ScraperProfiles from './008_scraper_profiles.sql?raw';
import m009CleanerLearning from './009_cleaner_learning.sql?raw';
import m010AiEmbeddings from './010_ai_embeddings.sql?raw';
import type { MigrationDefinition } from '../types.js';

export const MIGRATIONS: readonly MigrationDefinition[] = Object.freeze([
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
    Object.freeze({
        version: 3,
        name: '003_fts_search',
        sql: m003FtsSearch,
    }),
    Object.freeze({
        version: 5,
        name: '005_add_indexes_and_constraints',
        sql: m005AddIndexesAndConstraints,
    }),
    Object.freeze({
        version: 6,
        name: '006_user_preferences_v2',
        sql: m006UserPreferencesV2,
    }),
    Object.freeze({
        version: 7,
        name: '007_reading_sessions',
        sql: m007ReadingSessions,
    }),
    Object.freeze({
        version: 8,
        name: '008_scraper_profiles',
        sql: m008ScraperProfiles,
    }),
    Object.freeze({
        version: 9,
        name: '009_cleaner_learning',
        sql: m009CleanerLearning,
    }),
    Object.freeze({
        version: 10,
        name: '010_ai_embeddings',
        sql: m010AiEmbeddings,
    }),
]);

export const LATEST_SCHEMA_VERSION: number = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
