-- Migration 001: Initial shared SQLite schema for BanglaNews
-- Works identically on sql.js (browser WASM) and @tauri-apps/plugin-sql (desktop).

CREATE TABLE IF NOT EXISTS articles (
    id TEXT PRIMARY KEY,
    link TEXT,
    source_id TEXT,
    source TEXT,
    title TEXT NOT NULL,
    content TEXT,
    short_content TEXT,
    category TEXT,
    pub_date TEXT,
    is_date_unknown INTEGER NOT NULL DEFAULT 0,
    image_url TEXT,
    cached_at INTEGER,
    fetched_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_articles_pub_date ON articles(pub_date);
CREATE INDEX IF NOT EXISTS idx_articles_source_id ON articles(source_id);
CREATE INDEX IF NOT EXISTS idx_articles_category ON articles(category);
CREATE INDEX IF NOT EXISTS idx_articles_last_seen_at ON articles(last_seen_at);

CREATE TABLE IF NOT EXISTS preferences (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reading_history (
    article_id TEXT PRIMARY KEY,
    read_at TEXT,
    date_key TEXT,
    category TEXT,
    source TEXT,
    source_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_reading_history_date_key ON reading_history(date_key);

CREATE TABLE IF NOT EXISTS bookmarks (
    article_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS followed_topics (
    topic TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS offline_articles (
    article_id TEXT PRIMARY KEY,
    saved_at INTEGER NOT NULL,
    article_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS image_cache (
    url TEXT PRIMARY KEY,
    value TEXT,
    expires_at INTEGER NOT NULL,
    last_accessed INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_image_cache_expires_at ON image_cache(expires_at);
CREATE INDEX IF NOT EXISTS idx_image_cache_last_accessed ON image_cache(last_accessed);

CREATE TABLE IF NOT EXISTS summary_cache (
    cache_key TEXT PRIMARY KEY,
    article_id TEXT,
    content_hash TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_accessed INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_summary_cache_last_accessed ON summary_cache(last_accessed);
CREATE INDEX IF NOT EXISTS idx_summary_cache_article_id ON summary_cache(article_id);
