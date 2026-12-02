mod db;
mod db_commands;
mod db_pool;
mod migrations;
mod search;
mod updater;
mod webview_scraper;

use tauri::Manager;
use tracing::info;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

pub fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("banglanews=info,tauri=info"));

    let _ = tracing_subscriber::registry()
        .with(filter)
        .with(tracing_subscriber::fmt::layer().json())
        .try_init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_logging();

    if updater::apply_pending_update_if_ready() {
        info!("Pending update handoff launched; exiting current instance");
        std::process::exit(0);
    }

    info!("Starting BanglaNews Tauri application");

    let updater_manager = updater::UpdaterManager::default();

    tauri::Builder::default()
        .manage(db::SqliteState::default())
        .manage(db_commands::PooledDbState::default())
        .manage(updater_manager)
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .setup(|app| {
            let manager = app.state::<updater::UpdaterManager>().inner().clone();
            updater::spawn_background_updater(app.handle().clone(), manager);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db::sqlite_open,
            db::sqlite_execute,
            db::sqlite_select,
            db::sqlite_close,
            db_commands::db_init,
            db_commands::db_execute,
            db_commands::db_select,
            db_commands::db_transaction,
            db_commands::db_health_check,
            db_commands::db_backup,
            db_commands::db_migrate,
            db_commands::db_rollback,
            db_commands::db_migration_status,
            search::search_articles,
            search::get_search_suggestions,
            search::save_search_history,
            search::get_search_history,
            updater::get_update_status,
            updater::check_for_updates,
            updater::apply_update_now,
            webview_scraper::scrape_rendered_html,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
