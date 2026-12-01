-- Self-learning cross-article boilerplate fingerprinting per news source.
-- Blocks that appear verbatim across 3+ distinct articles from the same source
-- are automatically recognized as site boilerplate (footers, mastheads, promos).

CREATE TABLE IF NOT EXISTS source_block_fingerprints (
    source_id TEXT NOT NULL,
    block_hash TEXT NOT NULL,
    sample_text TEXT NOT NULL,
    seen_count INTEGER NOT NULL DEFAULT 1,
    last_article_id TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (source_id, block_hash)
);

CREATE INDEX IF NOT EXISTS idx_sbf_source_count
    ON source_block_fingerprints (source_id, seen_count DESC, updated_at DESC);
