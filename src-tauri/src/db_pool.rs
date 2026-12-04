use crate::db::{bind_json_value, sqlite_row_to_json};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    Pool, Sqlite, Transaction,
};
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};

const SLOW_QUERY_THRESHOLD_MS: u64 = 100;
const DEFAULT_STMT_CACHE_CAPACITY: usize = 100;

#[derive(Debug, Clone)]
pub struct PoolConfig {
    pub max_connections: u32,
    pub min_connections: u32,
    pub acquire_timeout: Duration,
    pub idle_timeout: Option<Duration>,
    pub max_lifetime: Option<Duration>,
    pub enable_wal: bool,
    pub wal_checkpoint_interval: Duration,
    pub busy_timeout: Duration,
    pub foreign_keys: bool,
    pub statement_cache_capacity: usize,
}

impl Default for PoolConfig {
    fn default() -> Self {
        Self {
            max_connections: 4,
            min_connections: 1,
            acquire_timeout: Duration::from_secs(10),
            idle_timeout: Some(Duration::from_secs(300)),
            max_lifetime: Some(Duration::from_secs(3600)),
            enable_wal: true,
            wal_checkpoint_interval: Duration::from_secs(60),
            busy_timeout: Duration::from_secs(5),
            foreign_keys: true,
            statement_cache_capacity: DEFAULT_STMT_CACHE_CAPACITY,
        }
    }
}

/// Frontend-friendly JSON configuration with millisecond durations.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolConfigInput {
    pub max_connections: Option<u32>,
    pub min_connections: Option<u32>,
    pub acquire_timeout_ms: Option<u64>,
    pub idle_timeout_ms: Option<u64>,
    pub max_lifetime_ms: Option<u64>,
    pub enable_wal: Option<bool>,
    pub wal_checkpoint_interval_ms: Option<u64>,
    pub busy_timeout_ms: Option<u64>,
    pub foreign_keys: Option<bool>,
    pub statement_cache_capacity: Option<usize>,
}

impl From<PoolConfigInput> for PoolConfig {
    fn from(input: PoolConfigInput) -> Self {
        let defaults = PoolConfig::default();
        let max_connections = input.max_connections.unwrap_or(defaults.max_connections).max(1);
        let min_connections = input
            .min_connections
            .unwrap_or(defaults.min_connections)
            .min(max_connections);

        Self {
            max_connections,
            min_connections,
            acquire_timeout: input
                .acquire_timeout_ms
                .map(Duration::from_millis)
                .unwrap_or(defaults.acquire_timeout),
            idle_timeout: match input.idle_timeout_ms {
                Some(0) => None,
                Some(ms) => Some(Duration::from_millis(ms)),
                None => defaults.idle_timeout,
            },
            max_lifetime: match input.max_lifetime_ms {
                Some(0) => None,
                Some(ms) => Some(Duration::from_millis(ms)),
                None => defaults.max_lifetime,
            },
            enable_wal: input.enable_wal.unwrap_or(defaults.enable_wal),
            wal_checkpoint_interval: input
                .wal_checkpoint_interval_ms
                .map(|ms| Duration::from_millis(ms.max(100)))
                .unwrap_or(defaults.wal_checkpoint_interval),
            busy_timeout: input
                .busy_timeout_ms
                .map(Duration::from_millis)
                .unwrap_or(defaults.busy_timeout),
            foreign_keys: input.foreign_keys.unwrap_or(defaults.foreign_keys),
            statement_cache_capacity: input
                .statement_cache_capacity
                .unwrap_or(defaults.statement_cache_capacity)
                .max(1),
        }
    }
}

/// LRU tracker for prepared SQL statements (pairs with sqlx's per-connection statement cache).
struct StmtCache {
    entries: HashMap<String, u64>,
    access_order: VecDeque<String>,
    max_size: usize,
}

impl StmtCache {
    fn new(max_size: usize) -> Self {
        Self {
            entries: HashMap::with_capacity(max_size),
            access_order: VecDeque::with_capacity(max_size),
            max_size: max_size.max(1),
        }
    }

    /// Records a statement lookup; returns `true` on cache hit and `false` on miss.
    fn touch(&mut self, sql: &str) -> bool {
        if let Some(count) = self.entries.get_mut(sql) {
            *count += 1;
            if let Some(pos) = self.access_order.iter().position(|s| s == sql) {
                self.access_order.remove(pos);
            }
            self.access_order.push_back(sql.to_string());
            true
        } else {
            if self.entries.len() >= self.max_size {
                if let Some(lru) = self.access_order.pop_front() {
                    self.entries.remove(&lru);
                }
            }
            let owned = sql.to_string();
            self.entries.insert(owned.clone(), 1);
            self.access_order.push_back(owned);
            false
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

#[derive(Debug, Default)]
struct PoolMetrics {
    total_queries: u64,
    cache_hits: u64,
    cache_misses: u64,
    total_query_time_ms: u64,
    failed_queries: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthStatus {
    pub healthy: bool,
    pub latency_ms: u64,
    pub pool_size: u32,
    pub idle_connections: usize,
    pub total_queries: u64,
    pub cache_hit_rate: f64,
    pub avg_query_time_ms: f64,
    pub failed_queries: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionStatement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<JsonValue>,
    /// Optional savepoint name; when set, wraps this statement in a SAVEPOINT
    /// and releases it on success (or rolls back to it on error if `continueOnError` is true).
    #[serde(default)]
    pub savepoint: Option<String>,
}

pub struct PooledDatabase {
    pool: Pool<Sqlite>,
    #[allow(dead_code)]
    config: PoolConfig,
    stmt_cache: Mutex<StmtCache>,
    metrics: Mutex<PoolMetrics>,
    checkpoint_task: Mutex<Option<JoinHandle<()>>>,
}

impl Drop for PooledDatabase {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.checkpoint_task.try_lock() {
            if let Some(handle) = guard.take() {
                handle.abort();
            }
        }
    }
}

impl PooledDatabase {
    pub async fn new(config: PoolConfig, db_path: &str) -> Result<Self, String> {
        let options = SqliteConnectOptions::new()
            .filename(db_path)
            .create_if_missing(true)
            .foreign_keys(config.foreign_keys)
            .busy_timeout(config.busy_timeout)
            .statement_cache_capacity(config.statement_cache_capacity)
            .journal_mode(if config.enable_wal {
                SqliteJournalMode::Wal
            } else {
                SqliteJournalMode::Delete
            });

        let pool = SqlitePoolOptions::new()
            .max_connections(config.max_connections)
            .min_connections(config.min_connections)
            .acquire_timeout(config.acquire_timeout)
            .idle_timeout(config.idle_timeout)
            .max_lifetime(config.max_lifetime)
            .connect_with(options)
            .await
            .map_err(|e| format!("Pool creation failed: {e}"))?;

        let checkpoint_task = if config.enable_wal && !config.wal_checkpoint_interval.is_zero() {
            let pool_clone = pool.clone();
            let interval = config.wal_checkpoint_interval;
            Some(tokio::spawn(async move {
                let mut ticker = tokio::time::interval(interval);
                // Skip the immediate first tick so startup is not stalled.
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    if let Err(e) = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
                        .execute(&pool_clone)
                        .await
                    {
                        warn!(error = %e, "Periodic WAL checkpoint failed");
                    } else {
                        debug!("Periodic WAL checkpoint completed");
                    }
                }
            }))
        } else {
            None
        };

        info!(
            db_path = %db_path,
            max_connections = config.max_connections,
            min_connections = config.min_connections,
            wal = config.enable_wal,
            "Initialized pooled SQLite database"
        );

        let cache_capacity = config.statement_cache_capacity;
        Ok(Self {
            pool,
            config,
            stmt_cache: Mutex::new(StmtCache::new(cache_capacity)),
            metrics: Mutex::new(PoolMetrics::default()),
            checkpoint_task: Mutex::new(checkpoint_task),
        })
    }

    pub fn pool(&self) -> &Pool<Sqlite> {
        &self.pool
    }

    #[allow(dead_code)]
    pub fn config(&self) -> &PoolConfig {
        &self.config
    }

    async fn record_statement_access(&self, sql: &str) {
        let hit = {
            let mut cache = self.stmt_cache.lock().await;
            cache.touch(sql)
        };
        let mut metrics = self.metrics.lock().await;
        if hit {
            metrics.cache_hits += 1;
        } else {
            metrics.cache_misses += 1;
        }
    }

    async fn record_query_outcome(&self, sql: &str, elapsed_ms: u64, ok: bool) {
        {
            let mut metrics = self.metrics.lock().await;
            metrics.total_queries += 1;
            metrics.total_query_time_ms += elapsed_ms;
            if !ok {
                metrics.failed_queries += 1;
            }
        }

        if elapsed_ms >= SLOW_QUERY_THRESHOLD_MS {
            warn!(elapsed_ms, ok, sql_preview = %sql.chars().take(120).collect::<String>(), "Slow SQLite query");
        } else {
            debug!(elapsed_ms, ok, "SQLite query completed");
        }
    }

    pub async fn execute(&self, sql: &str, params: Vec<JsonValue>) -> Result<ExecuteResult, String> {
        let start = Instant::now();
        self.record_statement_access(sql).await;

        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for param in &params {
            query = bind_json_value(query, param);
        }

        let outcome = query.execute(&self.pool).await;
        let elapsed = start.elapsed().as_millis() as u64;

        match outcome {
            Ok(result) => {
                self.record_query_outcome(sql, elapsed, true).await;
                Ok(ExecuteResult {
                    rows_affected: result.rows_affected(),
                    last_insert_id: result.last_insert_rowid(),
                })
            }
            Err(e) => {
                self.record_query_outcome(sql, elapsed, false).await;
                Err(format!("Execute failed: {e}"))
            }
        }
    }

    pub async fn select(
        &self,
        sql: &str,
        params: Vec<JsonValue>,
    ) -> Result<Vec<Map<String, JsonValue>>, String> {
        let start = Instant::now();
        self.record_statement_access(sql).await;

        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for param in &params {
            query = bind_json_value(query, param);
        }

        let outcome = query.fetch_all(&self.pool).await;
        let elapsed = start.elapsed().as_millis() as u64;

        match outcome {
            Ok(rows) => {
                self.record_query_outcome(sql, elapsed, true).await;
                Ok(rows.iter().map(sqlite_row_to_json).collect())
            }
            Err(e) => {
                self.record_query_outcome(sql, elapsed, false).await;
                Err(format!("Select failed: {e}"))
            }
        }
    }

    /// Executes an async closure inside a SQLite transaction, committing on `Ok`
    /// and rolling back automatically on `Err`.
    #[allow(dead_code)]
    pub async fn transaction<F, T>(&self, f: F) -> Result<T, String>
    where
        F: for<'c> FnOnce(
                &'c mut Transaction<'_, Sqlite>,
            ) -> Pin<Box<dyn Future<Output = Result<T, String>> + Send + 'c>>
            + Send,
        T: Send,
    {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| format!("Transaction start failed: {e}"))?;

        let result = f(&mut tx).await;

        match result {
            Ok(val) => {
                tx.commit()
                    .await
                    .map_err(|e| format!("Commit failed: {e}"))?;
                Ok(val)
            }
            Err(err) => {
                let _ = tx.rollback().await;
                Err(err)
            }
        }
    }

    /// Executes a batch of parameterized statements atomically inside a transaction,
    /// with optional SQLite SAVEPOINT support per statement.
    pub async fn execute_transaction(
        &self,
        statements: Vec<TransactionStatement>,
    ) -> Result<Vec<ExecuteResult>, String> {
        let start = Instant::now();
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| format!("Transaction start failed: {e}"))?;

        let mut results = Vec::with_capacity(statements.len());

        for stmt in &statements {
            self.record_statement_access(&stmt.sql).await;

            if let Some(ref sp_raw) = stmt.savepoint {
                let sp = sanitize_savepoint_name(sp_raw)?;
                sqlx::query(sqlx::AssertSqlSafe(format!("SAVEPOINT {sp}")))
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| format!("Savepoint {sp} failed: {e}"))?;
            }

            let mut query = sqlx::query(sqlx::AssertSqlSafe(stmt.sql.clone()));
            for param in &stmt.params {
                query = bind_json_value(query, param);
            }

            match query.execute(&mut *tx).await {
                Ok(res) => {
                    if let Some(ref sp_raw) = stmt.savepoint {
                        let sp = sanitize_savepoint_name(sp_raw)?;
                        sqlx::query(sqlx::AssertSqlSafe(format!("RELEASE SAVEPOINT {sp}")))
                            .execute(&mut *tx)
                            .await
                            .map_err(|e| format!("Release savepoint {sp} failed: {e}"))?;
                    }
                    results.push(ExecuteResult {
                        rows_affected: res.rows_affected(),
                        last_insert_id: res.last_insert_rowid(),
                    });
                }
                Err(e) => {
                    if let Some(ref sp_raw) = stmt.savepoint {
                        if let Ok(sp) = sanitize_savepoint_name(sp_raw) {
                            let _ = sqlx::query(sqlx::AssertSqlSafe(format!("ROLLBACK TO SAVEPOINT {sp}")))
                                .execute(&mut *tx)
                                .await;
                        }
                    }
                    let _ = tx.rollback().await;
                    let elapsed = start.elapsed().as_millis() as u64;
                    self.record_query_outcome(&stmt.sql, elapsed, false).await;
                    return Err(format!("Transaction statement failed: {e}"));
                }
            }
        }

        tx.commit()
            .await
            .map_err(|e| format!("Commit failed: {e}"))?;

        let elapsed = start.elapsed().as_millis() as u64;
        self.record_query_outcome("TRANSACTION", elapsed, true).await;
        Ok(results)
    }

    pub async fn health_check(&self) -> Result<HealthStatus, String> {
        let start = Instant::now();
        sqlx::query("SELECT 1")
            .execute(&self.pool)
            .await
            .map_err(|e| format!("Health check failed: {e}"))?;

        let latency_ms = start.elapsed().as_millis() as u64;
        let metrics = self.metrics.lock().await;
        let total_cache_lookups = metrics.cache_hits + metrics.cache_misses;

        Ok(HealthStatus {
            healthy: true,
            latency_ms,
            pool_size: self.pool.size(),
            idle_connections: self.pool.num_idle(),
            total_queries: metrics.total_queries,
            cache_hit_rate: if total_cache_lookups > 0 {
                metrics.cache_hits as f64 / total_cache_lookups as f64
            } else {
                0.0
            },
            avg_query_time_ms: if metrics.total_queries > 0 {
                metrics.total_query_time_ms as f64 / metrics.total_queries as f64
            } else {
                0.0
            },
            failed_queries: metrics.failed_queries,
        })
    }

    #[allow(dead_code)]
    pub async fn checkpoint_wal(&self) -> Result<(), String> {
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&self.pool)
            .await
            .map_err(|e| format!("WAL checkpoint failed: {e}"))?;
        Ok(())
    }

    pub async fn backup(&self, dest_path: &str) -> Result<(), String> {
        if dest_path.trim().is_empty() {
            return Err("Backup destination path cannot be empty".to_string());
        }
        let escaped = dest_path.replace('\'', "''");
        sqlx::query(sqlx::AssertSqlSafe(format!("VACUUM INTO '{escaped}'")))
            .execute(&self.pool)
            .await
            .map_err(|e| format!("Backup failed: {e}"))?;
        info!(dest_path = %dest_path, "SQLite backup completed");
        Ok(())
    }

    pub async fn close(&self) {
        if let Some(handle) = self.checkpoint_task.lock().await.take() {
            handle.abort();
        }
        self.pool.close().await;
    }
}

fn sanitize_savepoint_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(format!("Invalid savepoint name: {name}"));
    }
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn temp_db_path(label: &str) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        p.push(format!("banglanews_{label}_{ts}_{}.db", std::process::id()));
        p
    }

    fn cleanup_db(path: &std::path::Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[tokio::test]
    async fn concurrent_queries_and_metrics() {
        let path = temp_db_path("concurrent");
        let config = PoolConfig {
            max_connections: 4,
            min_connections: 1,
            wal_checkpoint_interval: Duration::from_secs(3600),
            ..PoolConfig::default()
        };
        let db = Arc::new(
            PooledDatabase::new(config, path.to_str().unwrap())
                .await
                .expect("pool init"),
        );

        db.execute(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT NOT NULL)",
            vec![],
        )
        .await
        .expect("create table");

        // 100 concurrent queries (50 writes + 50 reads)
        let mut handles = Vec::new();
        for i in 0..50 {
            let db_clone = Arc::clone(&db);
            handles.push(tokio::spawn(async move {
                db_clone
                    .execute(
                        "INSERT INTO items (id, val) VALUES (?, ?)",
                        vec![JsonValue::from(i), JsonValue::from(format!("v{i}"))],
                    )
                    .await
            }));
        }
        for h in handles {
            h.await.unwrap().expect("insert ok");
        }

        let mut read_handles = Vec::new();
        for i in 0..50 {
            let db_clone = Arc::clone(&db);
            read_handles.push(tokio::spawn(async move {
                db_clone
                    .select("SELECT val FROM items WHERE id = ?", vec![JsonValue::from(i)])
                    .await
            }));
        }
        for (i, h) in read_handles.into_iter().enumerate() {
            let rows = h.await.unwrap().expect("select ok");
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].get("val").unwrap(), &JsonValue::from(format!("v{i}")));
        }

        let health = db.health_check().await.expect("health");
        assert!(health.healthy);
        assert!(health.total_queries >= 101);
        assert!(health.cache_hit_rate > 0.9);
        assert_eq!(health.failed_queries, 0);

        db.checkpoint_wal().await.expect("wal checkpoint");
        db.close().await;
        cleanup_db(&path);
    }

    #[tokio::test]
    async fn transaction_commit_rollback_and_savepoints() {
        let path = temp_db_path("tx");
        let db = PooledDatabase::new(PoolConfig::default(), path.to_str().unwrap())
            .await
            .expect("pool init");

        db.execute(
            "CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER NOT NULL)",
            vec![],
        )
        .await
        .unwrap();

        // Successful transaction with savepoints
        let results = db
            .execute_transaction(vec![
                TransactionStatement {
                    sql: "INSERT INTO accounts (id, balance) VALUES (?, ?)".to_string(),
                    params: vec![JsonValue::from(1), JsonValue::from(100)],
                    savepoint: Some("sp_insert_1".to_string()),
                },
                TransactionStatement {
                    sql: "INSERT INTO accounts (id, balance) VALUES (?, ?)".to_string(),
                    params: vec![JsonValue::from(2), JsonValue::from(200)],
                    savepoint: Some("sp_insert_2".to_string()),
                },
            ])
            .await
            .expect("tx commit");
        assert_eq!(results.len(), 2);

        // Failing transaction should roll back completely
        let err = db
            .execute_transaction(vec![
                TransactionStatement {
                    sql: "INSERT INTO accounts (id, balance) VALUES (?, ?)".to_string(),
                    params: vec![JsonValue::from(3), JsonValue::from(300)],
                    savepoint: None,
                },
                TransactionStatement {
                    // Duplicate PK triggers error
                    sql: "INSERT INTO accounts (id, balance) VALUES (?, ?)".to_string(),
                    params: vec![JsonValue::from(1), JsonValue::from(999)],
                    savepoint: None,
                },
            ])
            .await;
        assert!(err.is_err());

        let rows = db
            .select("SELECT COUNT(*) AS cnt FROM accounts", vec![])
            .await
            .unwrap();
        assert_eq!(rows[0].get("cnt").unwrap(), &JsonValue::from(2));

        db.close().await;
        cleanup_db(&path);
    }

    #[tokio::test]
    async fn backup_creates_consistent_copy() {
        let path = temp_db_path("backup_src");
        let backup_path = temp_db_path("backup_dst");
        let db = PooledDatabase::new(PoolConfig::default(), path.to_str().unwrap())
            .await
            .expect("pool init");

        db.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)", vec![])
            .await
            .unwrap();
        db.execute(
            "INSERT INTO notes (id, body) VALUES (1, 'hello backup')",
            vec![],
        )
        .await
        .unwrap();

        db.backup(backup_path.to_str().unwrap())
            .await
            .expect("backup ok");

        let restored = PooledDatabase::new(PoolConfig::default(), backup_path.to_str().unwrap())
            .await
            .expect("open backup");
        let rows = restored
            .select("SELECT body FROM notes WHERE id = 1", vec![])
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get("body").unwrap(), &JsonValue::from("hello backup"));

        restored.close().await;
        db.close().await;
        cleanup_db(&path);
        cleanup_db(&backup_path);
    }

    #[test]
    fn stmt_cache_evicts_lru() {
        let mut cache = StmtCache::new(2);
        assert!(!cache.touch("SELECT 1"));
        assert!(!cache.touch("SELECT 2"));
        assert!(cache.touch("SELECT 1")); // SELECT 2 is now LRU
        assert!(!cache.touch("SELECT 3")); // evicts SELECT 2
        assert_eq!(cache.len(), 2);
        assert!(cache.touch("SELECT 1"));
        assert!(!cache.touch("SELECT 2")); // was evicted
    }
}
