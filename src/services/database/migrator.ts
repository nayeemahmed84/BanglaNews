import { DatabaseError } from './errors.js';
import { MIGRATIONS } from './migrations/index.js';
import type { DatabaseAdapter, MigrationDefinition, MigrationResult } from './types.js';

/**
 * Splits a multi-statement SQL script into individual executable statements,
 * respecting quoted string literals, quoted identifiers, and SQL comments.
 */
export function splitSqlStatements(sql: string): string[] {
    const statements: string[] = [];
    let current = '';
    let i = 0;
    let beginDepth = 0;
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

        // Track BEGIN ... END inside CREATE TRIGGER blocks
        if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
            const start = i;
            while (i < len && /[A-Za-z0-9_]/.test(sql[i])) {
                i += 1;
            }
            const word = sql.slice(start, i);
            const upper = word.toUpperCase();
            if (upper === 'BEGIN' && current.toUpperCase().includes('TRIGGER')) {
                beginDepth += 1;
            } else if (upper === 'END' && beginDepth > 0) {
                beginDepth -= 1;
            }
            current += word;
            continue;
        }

        if (ch === ';' && beginDepth === 0) {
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

function isFts5Statement(stmt: string): boolean {
    return /\bUSING\s+fts5\b/i.test(stmt) || /\barticles_fts\b/i.test(stmt);
}

async function supportsFts5(adapter: DatabaseAdapter): Promise<boolean> {
    try {
        const rows = await adapter.select<Record<string, unknown>>(
            "SELECT sqlite_compileoption_used('ENABLE_FTS5') AS has_fts5"
        );
        if (!rows.length) return false;
        const val = Object.values(rows[0])[0];
        return Number(val) === 1;
    } catch {
        return false;
    }
}

/**
 * Runs all pending ordered migrations atomically against the given adapter,
 * tracking schema version via PRAGMA user_version.
 */
export async function runMigrations(
    adapter: DatabaseAdapter,
    migrations: readonly MigrationDefinition[] = MIGRATIONS
): Promise<MigrationResult> {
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
    const hasFts5 = pending.some((m) => isFts5Statement(m.sql))
        ? await supportsFts5(adapter)
        : true;

    let currentVersion = fromVersion;
    for (const migration of pending) {
        const statements = splitSqlStatements(migration.sql);
        try {
            await adapter.transaction(async (tx) => {
                for (const stmt of statements) {
                    if (!hasFts5 && isFts5Statement(stmt)) {
                        continue;
                    }
                    await tx.execute(stmt);
                }
                await tx.execute(`PRAGMA user_version = ${migration.version}`);
            });
            currentVersion = migration.version;
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new DatabaseError(
                `Migration ${migration.version} (${migration.name}) failed: ${detail}`,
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
