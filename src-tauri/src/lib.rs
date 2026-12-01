mod db;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(db::SqliteState::default())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            db::sqlite_open,
            db::sqlite_execute,
            db::sqlite_select,
            db::sqlite_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
