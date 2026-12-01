use crate::db::SqliteState;
use crate::db_commands::PooledDbState;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Row, Sqlite};
use std::time::Instant;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchParams {
    pub query: String,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub source_ids: Option<Vec<String>>,
    pub category: Option<String>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub sort_by: Option<SearchSort>,
    pub highlight: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SearchSort {
    Relevance,
    DateDesc,
    DateAsc,
    Source,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub id: String,
    pub title: String,
    pub link: String,
    pub pub_date: Option<String>,
    pub source: String,
    pub source_id: String,
    pub category: Option<String>,
    pub image: Option<String>,
    pub snippet: String,
    pub rank: f64,
    pub highlighted_title: Option<String>,
    pub highlighted_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub results: Vec<SearchResult>,
    pub total_count: i64,
    pub took_ms: u64,
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHistoryEntry {
    pub query: String,
    pub result_count: i64,
    pub selected_result_id: Option<String>,
    pub created_at: i64,
}

/// Builds an FTS5-safe query string supporting quoted phrases and Unicode/Bengali prefix terms.
pub fn build_fts_query(user_query: &str) -> String {
    let trimmed = user_query.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    // Preserve explicit quoted phrases if balanced; otherwise tokenize words cleanly
    let sanitized = trimmed
        .replace('*', " ")
        .replace('?', " ")
        .replace('(', " ")
        .replace(')', " ")
        .replace(':', " ");

    let mut tokens = Vec::new();
    let mut in_quotes = false;
    let mut current = String::new();

    for ch in sanitized.chars() {
        if ch == '"' {
            if in_quotes {
                let phrase = current.trim();
                if !phrase.is_empty() {
                    tokens.push(format!("\"{}\"", phrase.replace('"', "\"\"")));
                }
                current.clear();
                in_quotes = false;
            } else {
                let word = current.trim();
                if !word.is_empty() {
                    tokens.push(format!("\"{}\"*", word.replace('"', "\"\"")));
                }
                current.clear();
                in_quotes = true;
            }
        } else if ch.is_whitespace() && !in_quotes {
            let word = current.trim();
            if !word.is_empty() {
                tokens.push(format!("\"{}\"*", word.replace('"', "\"\"")));
            }
            current.clear();
        } else {
            current.push(ch);
        }
    }

    let tail = current.trim();
    if !tail.is_empty() {
        tokens.push(format!("\"{}\"*", tail.replace('"', "\"\"")));
    }

    tokens.join(" OR ")
}

async fn resolve_pool(
    sqlite_state: &SqliteState,
    pooled_state: &PooledDbState,
    db_name: &str,
) -> Result<Pool<Sqlite>, String> {
    if let Some(pool) = sqlite_state.get_pool(db_name).await {
        return Ok(pool);
    }
    if let Some(pool) = pooled_state.get_pool().await {
        return Ok(pool);
    }
    Err(format!("Database not open: {db_name}"))
}

pub async fn search_articles_in_pool(
    pool: &Pool<Sqlite>,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    let start = Instant::now();
    let limit = params.limit.unwrap_or(50).clamp(1, 200);
    let offset = params.offset.unwrap_or(0).max(0);
    let highlight = params.highlight.unwrap_or(true);

    let fts_query = build_fts_query(&params.query);
    if fts_query.is_empty() {
        return Ok(SearchResponse {
            results: vec![],
            total_count: 0,
            took_ms: start.elapsed().as_millis() as u64,
            query: params.query,
        });
    }

    let mut where_clauses = vec!["articles_fts MATCH ?".to_string()];
    let mut bind_values: Vec<String> = vec![fts_query];

    if let Some(source_ids) = params.source_ids {
        let non_empty: Vec<String> = source_ids
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .collect();
        if !non_empty.is_empty() {
            let placeholders = vec!["?"; non_empty.len()].join(",");
            where_clauses.push(format!("articles.source_id IN ({placeholders})"));
            bind_values.extend(non_empty);
        }
    }

    if let Some(category) = params.category {
        let cat = category.trim();
        if !cat.is_empty() && cat != "All" {
            where_clauses.push("articles.category = ?".to_string());
            bind_values.push(cat.to_string());
        }
    }

    if let Some(date_from) = params.date_from {
        where_clauses.push("articles.fetched_at >= ?".to_string());
        bind_values.push(date_from.to_string());
    }

    if let Some(date_to) = params.date_to {
        where_clauses.push("articles.fetched_at <= ?".to_string());
        bind_values.push(date_to.to_string());
    }

    let where_clause = where_clauses.join(" AND ");

    let order_by = match params.sort_by.unwrap_or(SearchSort::Relevance) {
        SearchSort::Relevance => "rank ASC",
        SearchSort::DateDesc => "articles.pub_date DESC, articles.fetched_at DESC",
        SearchSort::DateAsc => "articles.pub_date ASC, articles.fetched_at ASC",
        SearchSort::Source => "articles.source ASC, articles.fetched_at DESC",
    };

    // Total count
    let count_sql = format!(
        "SELECT COUNT(*) AS cnt FROM articles_fts JOIN articles ON articles_fts.rowid = articles.rowid WHERE {where_clause}"
    );
    let mut count_q = sqlx::query_scalar::<_, i64>(&count_sql);
    for val in &bind_values {
        count_q = count_q.bind(val);
    }
    let total_count = count_q
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Count query failed: {e}"))?;

    // Main search query with custom BM25 weights (title=10, content=2, short_content=3, source=1.5, source_id=1, category=1.5, author=1)
    let select_columns = if highlight {
        "articles.id, articles.title, articles.link, articles.pub_date, articles.source, articles.source_id, articles.category, articles.image_url, articles.content, articles.short_content, bm25(articles_fts, 10.0, 2.0, 3.0, 1.5, 1.0, 1.5, 1.0) AS rank, highlight(articles_fts, 0, '<mark>', '</mark>') AS hl_title, snippet(articles_fts, 1, '<mark>', '</mark>', '…', 24) AS hl_content"
    } else {
        "articles.id, articles.title, articles.link, articles.pub_date, articles.source, articles.source_id, articles.category, articles.image_url, articles.content, articles.short_content, bm25(articles_fts, 10.0, 2.0, 3.0, 1.5, 1.0, 1.5, 1.0) AS rank, NULL AS hl_title, NULL AS hl_content"
    };

    let search_sql = format!(
        "SELECT {select_columns} FROM articles_fts JOIN articles ON articles_fts.rowid = articles.rowid WHERE {where_clause} ORDER BY {order_by} LIMIT ? OFFSET ?"
    );

    let mut search_q = sqlx::query(&search_sql);
    for val in &bind_values {
        search_q = search_q.bind(val);
    }
    search_q = search_q.bind(limit).bind(offset);

    let rows = search_q
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Search query failed: {e}"))?;

    let results: Vec<SearchResult> = rows
        .into_iter()
        .map(|row| {
            let content: Option<String> = row.try_get("content").ok();
            let short_content: Option<String> = row.try_get("short_content").ok();
            let hl_content: Option<String> = row
                .try_get::<Option<String>, _>("hl_content")
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty());

            let snippet = hl_content
                .clone()
                .or(short_content)
                .or_else(|| content.map(|c| truncate_chars(&c, 200)))
                .unwrap_or_default();

            SearchResult {
                id: row.try_get("id").unwrap_or_default(),
                title: row.try_get("title").unwrap_or_default(),
                link: row.try_get("link").unwrap_or_default(),
                pub_date: row.try_get::<Option<String>, _>("pub_date").ok().flatten(),
                source: row.try_get("source").unwrap_or_default(),
                source_id: row.try_get("source_id").unwrap_or_default(),
                category: row.try_get::<Option<String>, _>("category").ok().flatten(),
                image: row.try_get::<Option<String>, _>("image_url").ok().flatten(),
                snippet,
                rank: row.try_get("rank").unwrap_or(0.0),
                highlighted_title: row.try_get::<Option<String>, _>("hl_title").ok().flatten(),
                highlighted_content: hl_content,
            }
        })
        .collect();

    Ok(SearchResponse {
        results,
        total_count,
        took_ms: start.elapsed().as_millis() as u64,
        query: params.query,
    })
}

pub async fn get_search_suggestions_in_pool(
    pool: &Pool<Sqlite>,
    prefix: &str,
    limit: Option<i64>,
) -> Result<Vec<String>, String> {
    let fts_prefix = build_fts_query(prefix);
    if fts_prefix.is_empty() {
        return Ok(vec![]);
    }

    let limit = limit.unwrap_or(10).clamp(1, 50);
    let rows = sqlx::query(
        "SELECT DISTINCT title FROM articles_fts WHERE title MATCH ? ORDER BY bm25(articles_fts) ASC LIMIT ?",
    )
    .bind(fts_prefix)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Suggestions query failed: {e}"))?;

    Ok(rows
        .into_iter()
        .filter_map(|r| r.try_get::<String, _>("title").ok())
        .collect())
}

pub async fn save_search_history_in_pool(
    pool: &Pool<Sqlite>,
    query: &str,
    result_count: i64,
    selected_result_id: Option<String>,
) -> Result<(), String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(());
    }

    sqlx::query(
        "INSERT INTO search_history (query, result_count, selected_result_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(trimmed)
    .bind(result_count)
    .bind(selected_result_id)
    .bind(chrono::Utc::now().timestamp_millis())
    .execute(pool)
    .await
    .map_err(|e| format!("Save history failed: {e}"))?;

    Ok(())
}

pub async fn get_search_history_in_pool(
    pool: &Pool<Sqlite>,
    limit: Option<i64>,
) -> Result<Vec<SearchHistoryEntry>, String> {
    let limit = limit.unwrap_or(20).clamp(1, 100);
    let rows = sqlx::query(
        "SELECT query, result_count, selected_result_id, created_at FROM search_history ORDER BY created_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("History query failed: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| SearchHistoryEntry {
            query: row.try_get("query").unwrap_or_default(),
            result_count: row.try_get("result_count").unwrap_or(0),
            selected_result_id: row
                .try_get::<Option<String>, _>("selected_result_id")
                .ok()
                .flatten(),
            created_at: row.try_get("created_at").unwrap_or(0),
        })
        .collect())
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut iter = text.chars();
    let prefix: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

#[tauri::command]
pub async fn search_articles(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    search_articles_in_pool(&pool, params).await
}

#[tauri::command]
pub async fn get_search_suggestions(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    prefix: String,
    limit: Option<i64>,
) -> Result<Vec<String>, String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    get_search_suggestions_in_pool(&pool, &prefix, limit).await
}

#[tauri::command]
pub async fn save_search_history(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    query: String,
    result_count: i64,
    selected_result_id: Option<String>,
) -> Result<(), String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    save_search_history_in_pool(&pool, &query, result_count, selected_result_id).await
}

#[tauri::command]
pub async fn get_search_history(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    limit: Option<i64>,
) -> Result<Vec<SearchHistoryEntry>, String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    get_search_history_in_pool(&pool, limit).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db_pool::{PoolConfig, PooledDatabase};
    use crate::migrations::MigrationManager;

    fn temp_db_path(label: &str) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        p.push(format!(
            "banglanews_fts_{label}_{ts}_{}.db",
            std::process::id()
        ));
        p
    }

    fn cleanup_db(path: &std::path::Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    async fn setup_fts_db(label: &str) -> (std::path::PathBuf, PooledDatabase) {
        let path = temp_db_path(label);
        let db = PooledDatabase::new(PoolConfig::default(), path.to_str().unwrap())
            .await
            .expect("pool init");
        let migrator = MigrationManager::new(db.pool().clone()).await.unwrap();
        migrator.migrate().await.unwrap();
        (path, db)
    }

    #[tokio::test]
    async fn fts5_bengali_search_ranking_triggers_and_highlights() {
        let (path, db) = setup_fts_db("bengali").await;
        let pool = db.pool();

        // Insert Bengali and English articles — triggers must populate articles_fts automatically
        sqlx::query(
            "INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("a1")
        .bind("https://example.com/1")
        .bind("prothomalo")
        .bind("প্রথম আলো")
        .bind("বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়")
        .bind("ঢাকায় অনুষ্ঠিত ম্যাচে বাংলাদেশ ক্রিকেট দল দারুণ পারফরম্যান্স করেছে।")
        .bind("ঐতিহাসিক জয় পেল বাংলাদেশ")
        .bind("Sports")
        .bind("2026-12-01T10:00:00Z")
        .bind(1_700_000_100_i64)
        .bind(1_700_000_100_i64)
        .bind("{}")
        .execute(pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("a2")
        .bind("https://example.com/2")
        .bind("dailystar")
        .bind("The Daily Star")
        .bind("অর্থনীতির নতুন দিগন্ত")
        .bind("এই প্রতিবেদনে বাংলাদেশ ক্রিকেট নিয়ে সামান্য উল্লেখ রয়েছে।")
        .bind("অর্থনীতি প্রতিবেদন")
        .bind("Economy")
        .bind("2026-12-01T11:00:00Z")
        .bind(1_700_000_200_i64)
        .bind(1_700_000_200_i64)
        .bind("{}")
        .execute(pool)
        .await
        .unwrap();

        // Search Bengali term "ক্রিকেট" — title match (a1) must rank above content-only match (a2)
        let resp = search_articles_in_pool(
            pool,
            SearchParams {
                query: "ক্রিকেট".to_string(),
                limit: Some(10),
                offset: Some(0),
                source_ids: None,
                category: None,
                date_from: None,
                date_to: None,
                sort_by: Some(SearchSort::Relevance),
                highlight: Some(true),
            },
        )
        .await
        .expect("search ok");

        assert_eq!(resp.total_count, 2);
        assert_eq!(resp.results.len(), 2);
        assert_eq!(resp.results[0].id, "a1");
        assert!(resp.results[0]
            .highlighted_title
            .as_deref()
            .unwrap_or("")
            .contains("<mark>ক্রিকেট</mark>"));

        // Category filter
        let filtered = search_articles_in_pool(
            pool,
            SearchParams {
                query: "ক্রিকেট".to_string(),
                limit: Some(10),
                offset: None,
                source_ids: None,
                category: Some("Economy".to_string()),
                date_from: None,
                date_to: None,
                sort_by: None,
                highlight: Some(false),
            },
        )
        .await
        .unwrap();
        assert_eq!(filtered.total_count, 1);
        assert_eq!(filtered.results[0].id, "a2");

        // Suggestions
        let suggestions = get_search_suggestions_in_pool(pool, "বাংলা", Some(5))
            .await
            .unwrap();
        assert_eq!(suggestions.len(), 1);
        assert!(suggestions[0].contains("বাংলাদেশ"));

        // Update trigger sync
        sqlx::query("UPDATE articles SET title = ? WHERE id = 'a1'")
            .bind("ফুটবল টুর্নামেন্টে চমক")
            .execute(pool)
            .await
            .unwrap();

        let after_update = search_articles_in_pool(
            pool,
            SearchParams {
                query: "ফুটবল".to_string(),
                limit: Some(10),
                offset: None,
                source_ids: None,
                category: None,
                date_from: None,
                date_to: None,
                sort_by: None,
                highlight: Some(true),
            },
        )
        .await
        .unwrap();
        assert_eq!(after_update.total_count, 1);
        assert_eq!(after_update.results[0].id, "a1");

        // Delete trigger sync
        sqlx::query("DELETE FROM articles WHERE id = 'a1'")
            .execute(pool)
            .await
            .unwrap();

        let after_delete = search_articles_in_pool(
            pool,
            SearchParams {
                query: "ফুটবল".to_string(),
                limit: Some(10),
                offset: None,
                source_ids: None,
                category: None,
                date_from: None,
                date_to: None,
                sort_by: None,
                highlight: Some(false),
            },
        )
        .await
        .unwrap();
        assert_eq!(after_delete.total_count, 0);

        // Search history persistence
        save_search_history_in_pool(pool, "ক্রিকেট", 2, Some("a1".to_string()))
            .await
            .unwrap();
        let history = get_search_history_in_pool(pool, Some(10)).await.unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].query, "ক্রিকেট");
        assert_eq!(history[0].result_count, 2);
        assert_eq!(history[0].selected_result_id.as_deref(), Some("a1"));

        db.close().await;
        cleanup_db(&path);
    }

    #[test]
    fn build_fts_query_handles_special_chars_and_phrases() {
        assert_eq!(build_fts_query("  "), "");
        assert_eq!(
            build_fts_query("বাংলাদেশ ক্রিকেট"),
            "\"বাংলাদেশ\"* OR \"ক্রিকেট\"*"
        );
        assert_eq!(
            build_fts_query("\"ঢাকা মেট্রো\" রেল*"),
            "\"ঢাকা মেট্রো\" OR \"রেল\"*"
        );
    }
}
