-- Migration 005: Additional indexes and constraints for performance
ALTER TABLE articles ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_articles_source_fetched ON articles(source_id, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_articles_category_pubdate ON articles(category, pub_date DESC);
CREATE INDEX IF NOT EXISTS idx_articles_unread_recent ON articles(is_read, pub_date DESC) WHERE is_read = 0;
