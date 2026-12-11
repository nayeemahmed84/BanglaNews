use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Pool, Row, Sqlite};
use std::collections::HashSet;
use std::time::Instant;
use tracing::info;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationInfo {
    pub version: i64,
    pub name: String,
    pub applied_at: i64,
    pub checksum: String,
    pub execution_time_ms: u64,
    pub rolled_back: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationStatus {
    pub current_version: i64,
    pub applied: Vec<MigrationInfo>,
    pub pending: Vec<MigrationInfo>,
    pub dirty: bool,
}

#[derive(Debug, Clone)]
pub struct MigrationSpec {
    pub version: i64,
    pub name: String,
    pub up_sql: String,
    pub down_sql: Option<String>,
}

pub fn builtin_migrations() -> Vec<MigrationSpec> {
    vec![
        MigrationSpec {
            version: 1,
            name: "001_initial_schema".to_string(),
            up_sql: include_str!("../../src/services/database/migrations/001_initial_schema.sql")
                .to_string(),
            down_sql: None,
        },
        MigrationSpec {
            version: 2,
            name: "002_boilerplate_fingerprints".to_string(),
            up_sql: include_str!(
                "../../src/services/database/migrations/002_boilerplate_fingerprints.sql"
            )
            .to_string(),
            down_sql: Some(
                "DROP INDEX IF EXISTS idx_sbf_source_count;\nDROP TABLE IF EXISTS source_block_fingerprints;"
                    .to_string(),
            ),
        },
        MigrationSpec {
            version: 3,
            name: "003_fts_search".to_string(),
            up_sql: include_str!("../../src/services/database/migrations/003_fts_search.sql")
                .to_string(),
            down_sql: Some(
                include_str!("../../src/services/database/migrations/003_fts_search_down.sql")
                    .to_string(),
            ),
        },
        MigrationSpec {
            version: 5,
            name: "005_add_indexes_and_constraints".to_string(),
            up_sql: include_str!(
                "../../src/services/database/migrations/005_add_indexes_and_constraints.sql"
            )
            .to_string(),
            down_sql: Some(
                include_str!(
                    "../../src/services/database/migrations/005_add_indexes_and_constraints_down.sql"
                )
                .to_string(),
            ),
        },
        MigrationSpec {
            version: 6,
            name: "006_user_preferences_v2".to_string(),
            up_sql: include_str!(
                "../../src/services/database/migrations/006_user_preferences_v2.sql"
            )
            .to_string(),
            down_sql: Some(
                include_str!(
                    "../../src/services/database/migrations/006_user_preferences_v2_down.sql"
                )
                .to_string(),
            ),
        },
        MigrationSpec {
            version: 7,
            name: "007_reading_sessions".to_string(),
            up_sql: include_str!("../../src/services/database/migrations/007_reading_sessions.sql")
                .to_string(),
            down_sql: Some(
                include_str!("../../src/services/database/migrations/007_reading_sessions_down.sql")
                    .to_string(),
            ),
        },
        MigrationSpec {
            version: 8,
            name: "008_scraper_profiles".to_string(),
            up_sql: include_str!("../../src/services/database/migrations/008_scraper_profiles.sql")
                .to_string(),
            down_sql: Some(
                include_str!(
                    "../../src/services/database/migrations/008_scraper_profiles_down.sql"
                )
                .to_string(),
            ),
        },
        MigrationSpec {
            version: 9,
            name: "009_cleaner_learning".to_string(),
            up_sql: include_str!("../../src/services/database/migrations/009_cleaner_learning.sql")
                .to_string(),
            down_sql: Some(
                include_str!(
                    "../../src/services/database/migrations/009_cleaner_learning_down.sql"
                )
                .to_string(),
            ),
        },
        MigrationSpec {
            version: 10,
            name: "010_ai_embeddings".to_string(),
            up_sql: include_str!("../../src/services/database/migrations/010_ai_embeddings.sql")
                .to_string(),
            down_sql: Some(
                include_str!(
                    "../../src/services/database/migrations/010_ai_embeddings_down.sql"
                )
                .to_string(),
            ),
        },
    ]
}

pub struct MigrationManager {
    pool: Pool<Sqlite>,
    migrations: Vec<MigrationSpec>,
}

impl MigrationManager {
    pub async fn new(pool: Pool<Sqlite>) -> Result<Self, String> {
        Self::with_migrations(pool, builtin_migrations()).await
    }

    pub async fn with_migrations(
        pool: Pool<Sqlite>,
        mut migrations: Vec<MigrationSpec>,
    ) -> Result<Self, String> {
        migrations.sort_by_key(|m| m.version);

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS _migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at INTEGER NOT NULL,
                checksum TEXT NOT NULL,
                execution_time_ms INTEGER NOT NULL,
                rolled_back INTEGER NOT NULL DEFAULT 0
            )
            "#,
        )
        .execute(&pool)
        .await
        .map_err(|e| format!("Migrations table creation failed: {e}"))?;

        let manager = Self { pool, migrations };
        manager.sync_legacy_user_version().await?;
        Ok(manager)
    }

    /// If a database was previously migrated using `PRAGMA user_version` (by migrator.ts)
    /// before `_migrations` existed, backfill already-applied versions so we don't re-run them.
    async fn sync_legacy_user_version(&self) -> Result<(), String> {
        let existing_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _migrations")
            .fetch_one(&self.pool)
            .await
            .map_err(|e| format!("Failed to count migrations: {e}"))?;

        if existing_count > 0 {
            return Ok(());
        }

        let user_version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&self.pool)
            .await
            .unwrap_or(0);

        if user_version <= 0 {
            return Ok(());
        }

        let now = chrono::Utc::now().timestamp_millis();
        for m in &self.migrations {
            if m.version <= user_version {
                let checksum = calculate_checksum(&m.up_sql);
                sqlx::query(
                    "INSERT OR IGNORE INTO _migrations (version, name, applied_at, checksum, execution_time_ms, rolled_back) VALUES (?, ?, ?, ?, 0, 0)",
                )
                .bind(m.version)
                .bind(&m.name)
                .bind(now)
                .bind(&checksum)
                .execute(&self.pool)
                .await
                .map_err(|e| format!("Failed to backfill migration {}: {e}", m.version))?;
            }
        }

        Ok(())
    }

    pub async fn get_applied_migrations(&self) -> Result<Vec<MigrationInfo>, String> {
        let rows = sqlx::query(
            "SELECT version, name, applied_at, checksum, execution_time_ms, rolled_back FROM _migrations ORDER BY version",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("Fetch migrations failed: {e}"))?;

        let mut list = Vec::with_capacity(rows.len());
        for r in rows {
            let version: i64 = r
                .try_get("version")
                .map_err(|e| format!("Decode version failed: {e}"))?;
            let name: String = r
                .try_get("name")
                .map_err(|e| format!("Decode name failed: {e}"))?;
            let applied_at: i64 = r
                .try_get("applied_at")
                .map_err(|e| format!("Decode applied_at failed: {e}"))?;
            let checksum: String = r
                .try_get("checksum")
                .map_err(|e| format!("Decode checksum failed: {e}"))?;
            let execution_time_ms: i64 = r
                .try_get("execution_time_ms")
                .map_err(|e| format!("Decode execution_time_ms failed: {e}"))?;
            let rolled_back: i64 = r
                .try_get("rolled_back")
                .map_err(|e| format!("Decode rolled_back failed: {e}"))?;

            list.push(MigrationInfo {
                version,
                name,
                applied_at,
                checksum,
                execution_time_ms: execution_time_ms.max(0) as u64,
                rolled_back: rolled_back == 1,
            });
        }

        Ok(list)
    }

    pub async fn migrate(&self) -> Result<Vec<MigrationInfo>, String> {
        let applied = self.get_applied_migrations().await?;
        let active_versions: HashSet<i64> = applied
            .iter()
            .filter(|m| !m.rolled_back)
            .map(|m| m.version)
            .collect();

        let mut applied_new = Vec::new();

        for migration in &self.migrations {
            if active_versions.contains(&migration.version) {
                continue;
            }

            let start = Instant::now();
            let statements = split_sql_statements(&migration.up_sql);

            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|e| format!("Transaction start failed: {e}"))?;

            for sql in &statements {
                sqlx::query(sqlx::AssertSqlSafe(sql.clone()))
                    .persistent(false)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| format!("Migration {} ({}) failed: {e}", migration.version, migration.name))?;
            }

            let checksum = calculate_checksum(&migration.up_sql);
            let execution_time = start.elapsed().as_millis() as u64;
            let applied_at = chrono::Utc::now().timestamp_millis();

            sqlx::query(
                "INSERT OR REPLACE INTO _migrations (version, name, applied_at, checksum, execution_time_ms, rolled_back) VALUES (?, ?, ?, ?, ?, 0)",
            )
            .bind(migration.version)
            .bind(&migration.name)
            .bind(applied_at)
            .bind(&checksum)
            .bind(execution_time as i64)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Record migration failed: {e}"))?;

            sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA user_version = {}", migration.version)))
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Update user_version failed: {e}"))?;

            tx.commit()
                .await
                .map_err(|e| format!("Commit failed: {e}"))?;

            info!(
                version = migration.version,
                name = %migration.name,
                execution_time_ms = execution_time,
                "Applied database migration"
            );

            applied_new.push(MigrationInfo {
                version: migration.version,
                name: migration.name.clone(),
                applied_at,
                checksum,
                execution_time_ms: execution_time,
                rolled_back: false,
            });
        }

        Ok(applied_new)
    }

    pub async fn rollback(&self, target_version: i64) -> Result<Vec<MigrationInfo>, String> {
        let applied = self.get_applied_migrations().await?;
        let to_rollback: Vec<MigrationInfo> = applied
            .into_iter()
            .filter(|m| m.version > target_version && !m.rolled_back)
            .collect();

        if to_rollback.is_empty() {
            return Ok(vec![]);
        }

        // Verify rollback scripts exist for all target migrations before mutating state.
        let mut rollback_scripts: Vec<(&MigrationInfo, String)> = Vec::with_capacity(to_rollback.len());
        for m in to_rollback.iter().rev() {
            let spec = self
                .migrations
                .iter()
                .find(|s| s.version == m.version)
                .ok_or_else(|| format!("Migration specification {} not found", m.version))?;
            let down_sql = spec
                .down_sql
                .clone()
                .ok_or_else(|| format!("No rollback script for migration {}", m.version))?;
            rollback_scripts.push((m, down_sql));
        }

        let mut rolled_back = Vec::with_capacity(rollback_scripts.len());

        for (m, down_sql) in rollback_scripts {
            let statements = split_sql_statements(&down_sql);
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|e| format!("Transaction start failed: {e}"))?;

            for sql in &statements {
                sqlx::query(sqlx::AssertSqlSafe(sql.clone()))
                    .persistent(false)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| format!("Rollback {} failed: {e}", m.version))?;
            }

            sqlx::query("UPDATE _migrations SET rolled_back = 1 WHERE version = ?")
                .bind(m.version)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Mark rollback failed: {e}"))?;

            tx.commit()
                .await
                .map_err(|e| format!("Commit failed: {e}"))?;

            info!(version = m.version, name = %m.name, "Rolled back database migration");

            rolled_back.push(MigrationInfo {
                version: m.version,
                name: m.name.clone(),
                applied_at: m.applied_at,
                checksum: m.checksum.clone(),
                execution_time_ms: m.execution_time_ms,
                rolled_back: true,
            });
        }

        // Synchronize PRAGMA user_version to the highest remaining active version.
        let remaining = self.get_applied_migrations().await?;
        let new_version = remaining
            .iter()
            .filter(|m| !m.rolled_back)
            .map(|m| m.version)
            .max()
            .unwrap_or(0);
        sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA user_version = {new_version}")))
            .execute(&self.pool)
            .await
            .map_err(|e| format!("Update user_version after rollback failed: {e}"))?;

        Ok(rolled_back)
    }

    pub async fn status(&self) -> Result<MigrationStatus, String> {
        let all_recorded = self.get_applied_migrations().await?;
        let active_versions: HashSet<i64> = all_recorded
            .iter()
            .filter(|m| !m.rolled_back)
            .map(|m| m.version)
            .collect();

        let pending: Vec<MigrationInfo> = self
            .migrations
            .iter()
            .filter(|m| !active_versions.contains(&m.version))
            .map(|m| MigrationInfo {
                version: m.version,
                name: m.name.clone(),
                applied_at: 0,
                checksum: calculate_checksum(&m.up_sql),
                execution_time_ms: 0,
                rolled_back: false,
            })
            .collect();

        let dirty = all_recorded.iter().any(|m| m.rolled_back);
        let applied: Vec<MigrationInfo> = all_recorded
            .into_iter()
            .filter(|m| !m.rolled_back)
            .collect();
        let current_version = applied.iter().map(|m| m.version).max().unwrap_or(0);

        Ok(MigrationStatus {
            current_version,
            applied,
            pending,
            dirty,
        })
    }
}

pub fn calculate_checksum(sql: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(sql.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Splits a multi-statement SQL script into executable statements,
/// respecting single-quoted literals, double-quoted identifiers,
/// line comments (`--`), block comments (`/* ... */`), and `BEGIN ... END;` trigger blocks.
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut statements = Vec::new();
    let mut current = String::new();
    let mut i = 0;
    let mut begin_depth: usize = 0;

    while i < len {
        let ch = bytes[i] as char;
        let next = if i + 1 < len { bytes[i + 1] as char } else { '\0' };

        // Single-quoted string literal
        if ch == '\'' {
            current.push(ch);
            i += 1;
            while i < len {
                let c = sql[i..].chars().next().unwrap();
                current.push(c);
                i += c.len_utf8();
                if c == '\'' {
                    if i < len && bytes[i] == b'\'' {
                        current.push('\'');
                        i += 1;
                        continue;
                    }
                    break;
                }
            }
            continue;
        }

        // Double-quoted identifier
        if ch == '"' {
            current.push(ch);
            i += 1;
            while i < len {
                let c = sql[i..].chars().next().unwrap();
                current.push(c);
                i += c.len_utf8();
                if c == '"' {
                    if i < len && bytes[i] == b'"' {
                        current.push('"');
                        i += 1;
                        continue;
                    }
                    break;
                }
            }
            continue;
        }

        // Line comment --
        if ch == '-' && next == '-' {
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment /* ... */
        if ch == '/' && next == '*' {
            i += 2;
            while i < len {
                if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    i += 2;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Track BEGIN ... END for CREATE TRIGGER blocks
        if ch.is_ascii_alphabetic() {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let word = &sql[start..i];
            if word.eq_ignore_ascii_case("BEGIN") {
                // Only count BEGIN inside trigger/block definitions (after CREATE TRIGGER)
                if current.to_ascii_uppercase().contains("TRIGGER") {
                    begin_depth += 1;
                }
            } else if word.eq_ignore_ascii_case("END") && begin_depth > 0 {
                begin_depth -= 1;
            }
            current.push_str(word);
            continue;
        }

        if ch == ';' && begin_depth == 0 {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                statements.push(trimmed.to_string());
            }
            current.clear();
            i += 1;
            continue;
        }

        let c = sql[i..].chars().next().unwrap();
        current.push(c);
        i += c.len_utf8();
    }

    let tail = current.trim();
    if !tail.is_empty() {
        statements.push(tail.to_string());
    }

    statements
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db_pool::{PoolConfig, PooledDatabase};

    fn temp_db_path(label: &str) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        p.push(format!("banglanews_mig_{label}_{ts}_{}.db", std::process::id()));
        p
    }

    fn cleanup_db(path: &std::path::Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[tokio::test]
    async fn migrate_status_rollback_and_reapply() {
        let path = temp_db_path("lifecycle");
        let db = PooledDatabase::new(PoolConfig::default(), path.to_str().unwrap())
            .await
            .expect("pool init");

        let manager = MigrationManager::new(db.pool().clone())
            .await
            .expect("manager init");

        // Initially all builtin migrations are pending
        let initial = manager.status().await.expect("initial status");
        assert_eq!(initial.current_version, 0);
        assert!(initial.applied.is_empty());
        assert_eq!(initial.pending.len(), 6);
        assert!(!initial.dirty);

        // Apply all migrations
        let applied = manager.migrate().await.expect("migrate");
        assert_eq!(applied.len(), 6);
        assert_eq!(applied.last().unwrap().version, 7);

        // Idempotent second run
        let second = manager.migrate().await.expect("idempotent migrate");
        assert!(second.is_empty());

        let after = manager.status().await.expect("after status");
        assert_eq!(after.current_version, 7);
        assert_eq!(after.applied.len(), 6);
        assert!(after.pending.is_empty());
        assert!(!after.dirty);

        // Rollback to version 2 (rolls back 7, 6, 5, 3)
        let rolled = manager.rollback(2).await.expect("rollback to 2");
        assert_eq!(rolled.len(), 4);
        assert_eq!(rolled[0].version, 7);
        assert_eq!(rolled[1].version, 6);
        assert_eq!(rolled[2].version, 5);
        assert_eq!(rolled[3].version, 3);

        let after_rb = manager.status().await.expect("status after rollback");
        assert_eq!(after_rb.current_version, 2);
        assert_eq!(after_rb.applied.len(), 2);
        assert_eq!(after_rb.pending.len(), 4);
        assert!(after_rb.dirty);

        // Re-apply rolled-back migrations
        let reapplied = manager.migrate().await.expect("re-migrate");
        assert_eq!(reapplied.len(), 4);

        let final_status = manager.status().await.expect("final status");
        assert_eq!(final_status.current_version, 7);
        assert_eq!(final_status.applied.len(), 6);
        assert!(final_status.pending.is_empty());
        assert!(!final_status.dirty);

        db.close().await;
        cleanup_db(&path);
    }

    #[tokio::test]
    async fn rollback_fails_cleanly_when_no_down_script() {
        let path = temp_db_path("no_down");
        let db = PooledDatabase::new(PoolConfig::default(), path.to_str().unwrap())
            .await
            .expect("pool init");
        let manager = MigrationManager::new(db.pool().clone()).await.unwrap();
        manager.migrate().await.unwrap();

        // Version 1 has no down script, so rolling back to 0 must fail without mutating DB
        let err = manager.rollback(0).await;
        assert!(err.is_err());
        let status = manager.status().await.unwrap();
        assert_eq!(status.current_version, 7);

        db.close().await;
        cleanup_db(&path);
    }
}
