use crate::db_pool::{
    ExecuteResult, HealthStatus, PoolConfig, PoolConfigInput, PooledDatabase, TransactionStatement,
};
use crate::migrations::{MigrationInfo, MigrationManager, MigrationStatus};
use serde_json::{Map, Value as JsonValue};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tokio::sync::RwLock;

#[derive(Default)]
pub struct PooledDbState {
    db: RwLock<Option<Arc<PooledDatabase>>>,
}

impl PooledDbState {
    async fn get(&self) -> Result<Arc<PooledDatabase>, String> {
        self.db
            .read()
            .await
            .as_ref()
            .cloned()
            .ok_or_else(|| "Pooled database not initialized. Call db_init first.".to_string())
    }

    pub(crate) async fn get_pool(&self) -> Option<sqlx::Pool<sqlx::Sqlite>> {
        self.db.read().await.as_ref().map(|db| db.pool().clone())
    }
}

#[tauri::command]
pub async fn db_init(
    app: AppHandle,
    state: State<'_, PooledDbState>,
    db_name: String,
    config: Option<PoolConfigInput>,
) -> Result<String, String> {
    let raw = db_name.strip_prefix("sqlite:").unwrap_or(&db_name).trim();
    if raw.is_empty() {
        return Err("Database name cannot be empty".to_string());
    }

    let db_path = if PathBuf::from(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        let app_dir = app
            .path()
            .app_config_dir()
            .map_err(|e| format!("App config dir failed: {e}"))?;
        std::fs::create_dir_all(&app_dir)
            .map_err(|e| format!("Create dir failed: {e}"))?;
        app_dir.join(raw)
    };

    let pool_config: PoolConfig = config.map(Into::into).unwrap_or_default();
    let db = PooledDatabase::new(pool_config, &db_path.to_string_lossy()).await?;

    // Run pending migrations automatically on init
    let migration_manager = MigrationManager::new(db.pool().clone()).await?;
    migration_manager.migrate().await?;

    // Swap into managed state, closing any previous pool cleanly
    let previous = {
        let mut guard = state.db.write().await;
        guard.replace(Arc::new(db))
    };
    if let Some(prev) = previous {
        prev.close().await;
    }

    Ok("Database initialized".to_string())
}

#[tauri::command]
pub async fn db_execute(
    state: State<'_, PooledDbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<ExecuteResult, String> {
    let db = state.get().await?;
    db.execute(&sql, params).await
}

#[tauri::command]
pub async fn db_select(
    state: State<'_, PooledDbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    let db = state.get().await?;
    db.select(&sql, params).await
}

#[tauri::command]
pub async fn db_transaction(
    state: State<'_, PooledDbState>,
    statements: Vec<TransactionStatement>,
) -> Result<Vec<ExecuteResult>, String> {
    let db = state.get().await?;
    db.execute_transaction(statements).await
}

#[tauri::command]
pub async fn db_health_check(
    state: State<'_, PooledDbState>,
) -> Result<HealthStatus, String> {
    let db = state.get().await?;
    db.health_check().await
}

#[tauri::command]
pub async fn db_backup(
    state: State<'_, PooledDbState>,
    dest_path: String,
) -> Result<String, String> {
    let db = state.get().await?;
    db.backup(&dest_path).await?;
    Ok("Backup completed".to_string())
}

#[tauri::command]
pub async fn db_migrate(
    state: State<'_, PooledDbState>,
) -> Result<Vec<MigrationInfo>, String> {
    let db = state.get().await?;
    let manager = MigrationManager::new(db.pool().clone()).await?;
    manager.migrate().await
}

#[tauri::command]
pub async fn db_rollback(
    state: State<'_, PooledDbState>,
    target_version: i64,
) -> Result<Vec<MigrationInfo>, String> {
    let db = state.get().await?;
    let manager = MigrationManager::new(db.pool().clone()).await?;
    manager.rollback(target_version).await
}

#[tauri::command]
pub async fn db_migration_status(
    state: State<'_, PooledDbState>,
) -> Result<MigrationStatus, String> {
    let db = state.get().await?;
    let manager = MigrationManager::new(db.pool().clone()).await?;
    manager.status().await
}

#[tauri::command]
pub async fn db_close(state: State<'_, PooledDbState>) -> Result<bool, String> {
    let previous = {
        let mut guard = state.db.write().await;
        guard.take()
    };
    if let Some(prev) = previous {
        prev.close().await;
        Ok(true)
    } else {
        Ok(false)
    }
}
