-- Migration 006: Add versioning to preferences for conflict resolution
ALTER TABLE preferences ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE preferences ADD COLUMN client_id TEXT;
ALTER TABLE preferences ADD COLUMN updated_at_server INTEGER;
