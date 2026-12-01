-- Rollback Migration 006: Remove versioning columns from preferences
ALTER TABLE preferences DROP COLUMN updated_at_server;
ALTER TABLE preferences DROP COLUMN client_id;
ALTER TABLE preferences DROP COLUMN version;
