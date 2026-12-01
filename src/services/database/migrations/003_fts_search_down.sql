-- Rollback Migration 003: Remove FTS5 index, triggers, search_history, and author column
DROP INDEX IF EXISTS idx_search_history_created_at;
DROP TABLE IF EXISTS search_history;

DROP TRIGGER IF EXISTS articles_au;
DROP TRIGGER IF EXISTS articles_ad;
DROP TRIGGER IF EXISTS articles_ai;
DROP TABLE IF EXISTS articles_fts;

ALTER TABLE articles DROP COLUMN author;
