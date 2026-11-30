import { DatabaseError } from './errors.js';
import { MIGRATIONS } from './migrations/index.js';

/**
 * Splits a multi-statement SQL script into individual executable statements,
 * respecting quoted string literals, quoted identifiers, and SQL comments.
 */
export function splitSqlStatements(sql) {
    const statements = [];
    let current = '';
    let i = 0;
    const len = sql.length;

    while (i < len) {
        const ch = sql[i];
        const next = i + 1 < len ? sql[i + 1] : '';

        // Single-quoted string literal
        if (ch === "'") {
            current += ch;
            i += 1;
            while (i < len) {
                current += sql[i];
                if (sql[i] === "'") {
                    if (i + 1 < len && sql[i + 1] === "'") {
                        current += sql[i + 1];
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
            current += ch;
            i += 1;
            while (i < len) {
                current += sql[i];
                if (sql[i] === '"') {
                    if (i + 1 < len && sql[i + 1] === '"') {
                        current += sql[i + 1];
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
                i += 1;
            }
            continue;
        }

        // Block comment /* ... */
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < len) {
                if (sql[i] === '*' && i + 1 < len && sql[i + 1] === '/') {
                    i += 2;
                    break;
                }
                i += 1;
            }
            continue;
        }

        if (ch === ';') {
            const trimmed = current.trim();
            if (trimmed.length > 0) {
                statements.push(trimmed);
            }
            current = '';
            i += 1;
            continue;
        }

        current += ch;
        i += 1;
    }

    const tail = current.trim();
    if (tail.length > 0) {
        statements.push(tail);
    }

    return statements;
}

/**
 * Runs all pending ordered migrations atomically against the given adapter,
 * tracking schema version via PRAGMA user_version.
 */
export async function runMigrations(adapter, migrations = MIGRATIONS) {
    const ordered = [...migrations].sort((a, b) => a.version - b.version);

    for (let i = 0; i < ordered.length; i += 1) {
        const m = ordered[i];
        if (!Number.isInteger(m.version) || m.version <= 0) {
            throw new DatabaseError(`Invalid migration version: ${m.version}`, {
                code: 'DB_MIGRATION_INVALID',
            });
        }
        if (i > 0 && m.version <= ordered[i - 1].version) {
            throw new DatabaseError(`Duplicate or non-increasing migration version: ${m.version}`, {
                code: 'DB_MIGRATION_INVALID',
            });
        }
    }

    const fromVersion = await adapter.getSchemaVersion();
    const pending = ordered.filter((m) => m.version > fromVersion);

    let currentVersion = fromVersion;
    for (const migration of pending) {
        const statements = splitSqlStatements(migration.sql);
        try {
            await adapter.transaction(async (tx) => {
                for (const stmt of statements) {
                    await tx.execute(stmt);
                }
                await tx.execute(`PRAGMA user_version = ${migration.version}`);
            });
            currentVersion = migration.version;
        } catch (err) {
            throw new DatabaseError(
                `Migration ${migration.version} (${migration.name}) failed: ${err.message}`,
                { code: 'DB_MIGRATION_FAILED', cause: err }
            );
        }
    }

    return {
        fromVersion,
        toVersion: currentVersion,
        appliedCount: pending.length,
    };
}
