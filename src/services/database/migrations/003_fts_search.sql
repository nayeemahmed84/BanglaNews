-- Migration 003: Full-Text Search with SQLite FTS5 & Search History
ALTER TABLE articles ADD COLUMN author TEXT;

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
    title,
    content,
    short_content,
    source,
    source_id,
    category,
    author,
    content='articles',
    content_rowid='rowid',
    tokenize='unicode61'
);

-- Triggers to keep FTS5 index synchronized with articles table
CREATE TRIGGER IF NOT EXISTS articles_ai AFTER INSERT ON articles BEGIN
    INSERT INTO articles_fts(rowid, title, content, short_content, source, source_id, category, author)
    VALUES (new.rowid, new.title, new.content, new.short_content, new.source, new.source_id, new.category, new.author);
END;

CREATE TRIGGER IF NOT EXISTS articles_ad AFTER DELETE ON articles BEGIN
    INSERT INTO articles_fts(articles_fts, rowid, title, content, short_content, source, source_id, category, author)
    VALUES ('delete', old.rowid, old.title, old.content, old.short_content, old.source, old.source_id, old.category, old.author);
END;

CREATE TRIGGER IF NOT EXISTS articles_au AFTER UPDATE ON articles BEGIN
    INSERT INTO articles_fts(articles_fts, rowid, title, content, short_content, source, source_id, category, author)
    VALUES ('delete', old.rowid, old.title, old.content, old.short_content, old.source, old.source_id, old.category, old.author);
    INSERT INTO articles_fts(rowid, title, content, short_content, source, source_id, category, author)
    VALUES (new.rowid, new.title, new.content, new.short_content, new.source, new.source_id, new.category, new.author);
END;

-- Populate FTS5 index for any pre-existing rows
INSERT INTO articles_fts(articles_fts) VALUES('rebuild');

-- Search history table
CREATE TABLE IF NOT EXISTS search_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    query TEXT NOT NULL,
    result_count INTEGER NOT NULL,
    selected_result_id TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_search_history_created_at ON search_history(created_at);
