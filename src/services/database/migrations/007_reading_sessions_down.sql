-- Rollback Migration 007: Drop reading_sessions table and indexes
DROP INDEX IF EXISTS idx_reading_sessions_started;
DROP INDEX IF EXISTS idx_reading_sessions_article;
DROP TABLE IF EXISTS reading_sessions;
