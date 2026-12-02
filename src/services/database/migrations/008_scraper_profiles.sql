-- Migration 008: Adaptive per-domain scraper profiles and feed HTTP cache (ETag / Last-Modified)
CREATE TABLE IF NOT EXISTS domain_scraper_profiles (
    hostname TEXT PRIMARY KEY,
    preferred_strategy TEXT,
    preferred_selector TEXT,
    requires_webview INTEGER NOT NULL DEFAULT 0,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    last_success_at INTEGER,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS feed_http_cache (
    url TEXT PRIMARY KEY,
    etag TEXT,
    last_modified TEXT,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dsp_updated_at ON domain_scraper_profiles(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_fhc_updated_at ON feed_http_cache(updated_at DESC);
