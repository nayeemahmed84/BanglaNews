-- Migration 010: Local On-Device AI Embeddings & Response Cache
-- Stores L2-normalized dense embeddings (base64 Float32) per article and caches
-- local AI outputs (translations, cluster syntheses, daily briefings, Q&A).

CREATE TABLE IF NOT EXISTS article_embeddings (
    article_id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    vector_b64 TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_article_embeddings_model
    ON article_embeddings(model_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_cache (
    cache_key TEXT PRIMARY KEY,
    feature TEXT NOT NULL,
    provider TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ai_cache_feature_expires
    ON ai_cache(feature, expires_at);
