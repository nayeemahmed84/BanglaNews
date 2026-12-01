-- Rollback Migration 005: Drop indexes and is_read column
DROP INDEX IF EXISTS idx_articles_unread_recent;
DROP INDEX IF EXISTS idx_articles_category_pubdate;
DROP INDEX IF EXISTS idx_articles_source_fetched;

ALTER TABLE articles DROP COLUMN is_read;
