-- Migration 009: Self-learning per-source cleaner patterns (unusual DOM selectors,
-- recurring banner/ad media URLs, source-specific inline prefixes/suffixes, and
-- distinct-article tracking for fast unusual-content promotion).

CREATE TABLE IF NOT EXISTS source_cleaner_patterns (
    source_id TEXT NOT NULL,
    pattern_type TEXT NOT NULL, -- 'selector' | 'media_url' | 'inline_prefix' | 'inline_suffix' | 'suspect_hash'
    pattern_value TEXT NOT NULL,
    sample_text TEXT NOT NULL DEFAULT '',
    seen_count INTEGER NOT NULL DEFAULT 1,
    recent_article_ids TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (source_id, pattern_type, pattern_value)
);

CREATE INDEX IF NOT EXISTS idx_scp_source_type_count
    ON source_cleaner_patterns (source_id, pattern_type, seen_count DESC, updated_at DESC);
