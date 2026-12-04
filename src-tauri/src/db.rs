use serde::Serialize;
use serde_json::{Map, Value as JsonValue};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow},
    Column, Pool, Row, Sqlite, TypeInfo, ValueRef,
};
use std::{collections::HashMap, path::PathBuf, time::Duration};
use tauri::{async_runtime::Mutex, AppHandle, Manager, State};

pub struct SqliteState {
    pools: Mutex<HashMap<String, Pool<Sqlite>>>,
}

impl SqliteState {
    pub(crate) async fn get_pool(&self, db_name: &str) -> Option<Pool<Sqlite>> {
        let pools = self.pools.lock().await;
        if let Some(pool) = pools.get(db_name) {
            return Some(pool.clone());
        }
        // Also match canonical Tauri DB URL variants (e.g. "banglanews" -> "sqlite:banglanews.db")
        let with_ext = if db_name.ends_with(".db") {
            db_name.to_string()
        } else {
            format!("{db_name}.db")
        };
        let with_prefix = if with_ext.starts_with("sqlite:") {
            with_ext.clone()
        } else {
            format!("sqlite:{with_ext}")
        };
        pools
            .get(&with_prefix)
            .or_else(|| pools.get(&with_ext))
            .or_else(|| pools.values().next())
            .cloned()
    }
}

impl Default for SqliteState {
    fn default() -> Self {
        Self {
            pools: Mutex::new(HashMap::new()),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

fn resolve_sqlite_path(app: &AppHandle, db_url: &str) -> Result<PathBuf, String> {
    let raw = db_url.strip_prefix("sqlite:").unwrap_or(db_url).trim();
    if raw.is_empty() {
        return Err("SQLite database path cannot be empty.".to_string());
    }

    let path = PathBuf::from(raw);
    if path.is_absolute() {
        return Ok(path);
    }

    // Matches tauri-plugin-sql's BaseDirectory::AppConfig resolution so existing
    // banglanews.db files are opened in-place without migration.
    let base_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config directory: {e}"))?;
    std::fs::create_dir_all(&base_dir)
        .map_err(|e| format!("Failed to create app config directory: {e}"))?;
    Ok(base_dir.join(path))
}

pub(crate) fn bind_json_value<'q>(
    query: sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments>,
    value: &'q JsonValue,
) -> sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments> {
    match value {
        JsonValue::Null => query.bind(Option::<String>::None),
        JsonValue::Bool(b) => query.bind(*b),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                query.bind(i)
            } else if let Some(u) = n.as_u64() {
                if u <= i64::MAX as u64 {
                    query.bind(u as i64)
                } else {
                    query.bind(u as f64)
                }
            } else if let Some(f) = n.as_f64() {
                query.bind(f)
            } else {
                query.bind(Option::<String>::None)
            }
        }
        JsonValue::String(s) => query.bind(s.as_str()),
        other => query.bind(other.to_string()),
    }
}

pub(crate) fn sqlite_row_to_json(row: &SqliteRow) -> Map<String, JsonValue> {
    let mut obj = Map::new();
    for (idx, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let val_ref = match row.try_get_raw(idx) {
            Ok(v) => v,
            Err(_) => {
                obj.insert(name, JsonValue::Null);
                continue;
            }
        };

        if val_ref.is_null() {
            obj.insert(name, JsonValue::Null);
            continue;
        }

        let type_info = val_ref.type_info();
        let type_name = type_info.name();
        let json_val = match type_name {
            "NULL" => JsonValue::Null,
            "BOOLEAN" => row
                .try_get::<bool, _>(idx)
                .map(JsonValue::Bool)
                .unwrap_or(JsonValue::Null),
            "INTEGER" | "INT" | "INT4" | "INT8" | "BIGINT" => row
                .try_get::<i64, _>(idx)
                .map(JsonValue::from)
                .unwrap_or(JsonValue::Null),
            "REAL" | "FLOAT" | "DOUBLE" | "NUMERIC" => row
                .try_get::<f64, _>(idx)
                .ok()
                .and_then(serde_json::Number::from_f64)
                .map(JsonValue::Number)
                .unwrap_or(JsonValue::Null),
            "BLOB" => row
                .try_get::<Vec<u8>, _>(idx)
                .map(|bytes| {
                    JsonValue::Array(bytes.into_iter().map(JsonValue::from).collect())
                })
                .unwrap_or(JsonValue::Null),
            _ => {
                if let Ok(s) = row.try_get::<String, _>(idx) {
                    JsonValue::String(s)
                } else if let Ok(i) = row.try_get::<i64, _>(idx) {
                    JsonValue::from(i)
                } else if let Ok(f) = row.try_get::<f64, _>(idx) {
                    serde_json::Number::from_f64(f)
                        .map(JsonValue::Number)
                        .unwrap_or(JsonValue::Null)
                } else {
                    JsonValue::Null
                }
            }
        };
        obj.insert(name, json_val);
    }
    obj
}

#[tauri::command]
pub async fn sqlite_open(
    app: AppHandle,
    state: State<'_, SqliteState>,
    db: String,
) -> Result<String, String> {
    let mut pools = state.pools.lock().await;
    if let Some(existing) = pools.get(&db) {
        // Recover cleanly if a webview reload interrupted an in-flight transaction.
        let _ = sqlx::query("ROLLBACK").execute(existing).await;
        return Ok(db);
    }

    let full_path = resolve_sqlite_path(&app, &db)?;

    let options = SqliteConnectOptions::new()
        .filename(&full_path)
        .create_if_missing(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
        .journal_mode(SqliteJournalMode::Wal);

    // Pin the pool to a single persistent connection so BEGIN IMMEDIATE / COMMIT /
    // ROLLBACK and all statements inside a transaction always run on the exact same
    // SQLite connection and never deadlock against sibling pooled connections.
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect_with(options)
        .await
        .map_err(|e| format!("Failed to open SQLite database ({db}): {e}"))?;

    pools.insert(db.clone(), pool);
    Ok(db)
}

#[tauri::command]
pub async fn sqlite_execute(
    state: State<'_, SqliteState>,
    db: String,
    query: String,
    values: Vec<JsonValue>,
) -> Result<ExecuteResult, String> {
    let pool = {
        let pools = state.pools.lock().await;
        pools
            .get(&db)
            .cloned()
            .ok_or_else(|| format!("SQLite database is not open: {db}"))?
    };

    let mut q = sqlx::query(sqlx::AssertSqlSafe(query));
    for val in &values {
        q = bind_json_value(q, val);
    }

    let result = q
        .execute(&pool)
        .await
        .map_err(|e| format!("SQLite execute failed: {e}"))?;

    Ok(ExecuteResult {
        rows_affected: result.rows_affected(),
        last_insert_id: result.last_insert_rowid(),
    })
}

#[tauri::command]
pub async fn sqlite_select(
    state: State<'_, SqliteState>,
    db: String,
    query: String,
    values: Vec<JsonValue>,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    let pool = {
        let pools = state.pools.lock().await;
        pools
            .get(&db)
            .cloned()
            .ok_or_else(|| format!("SQLite database is not open: {db}"))?
    };

    let mut q = sqlx::query(sqlx::AssertSqlSafe(query));
    for val in &values {
        q = bind_json_value(q, val);
    }

    let rows = q
        .fetch_all(&pool)
        .await
        .map_err(|e| format!("SQLite select failed: {e}"))?;

    Ok(rows.iter().map(sqlite_row_to_json).collect())
}

#[tauri::command]
pub async fn sqlite_close(
    state: State<'_, SqliteState>,
    db: Option<String>,
) -> Result<bool, String> {
    let removed: Vec<Pool<Sqlite>> = {
        let mut pools = state.pools.lock().await;
        match db {
            Some(key) => pools.remove(&key).into_iter().collect(),
            None => pools.drain().map(|(_, pool)| pool).collect(),
        }
    };

    for pool in removed {
        let _ = sqlx::query("ROLLBACK").execute(&pool).await;
        pool.close().await;
    }

    Ok(true)
}
