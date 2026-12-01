import { getDatabase } from '../index.js';

interface BookmarkRow {
    article_id: string;
    [key: string]: unknown;
}

export interface ToggleBookmarkResult {
    bookmarked: boolean;
    bookmarks: string[];
}

export async function getBookmarks(): Promise<string[]> {
    const db = await getDatabase();
    const rows = await db.select<BookmarkRow>(
        'SELECT article_id FROM bookmarks ORDER BY created_at ASC, article_id ASC'
    );
    return rows.map((row) => row.article_id);
}

export async function addBookmark(articleId: string, createdAt: number = Date.now()): Promise<void> {
    const id = String(articleId);
    const db = await getDatabase();
    await db.execute(
        'INSERT OR IGNORE INTO bookmarks (article_id, created_at) VALUES (?, ?)',
        [id, createdAt]
    );
}

export async function removeBookmark(articleId: string): Promise<void> {
    const id = String(articleId);
    const db = await getDatabase();
    await db.execute('DELETE FROM bookmarks WHERE article_id = ?', [id]);
}

export async function toggleBookmark(articleId: string): Promise<ToggleBookmarkResult> {
    const id = String(articleId);
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const existing = await tx.select<BookmarkRow>(
            'SELECT article_id FROM bookmarks WHERE article_id = ?',
            [id]
        );
        let bookmarked: boolean;
        if (existing.length > 0) {
            await tx.execute('DELETE FROM bookmarks WHERE article_id = ?', [id]);
            bookmarked = false;
        } else {
            await tx.execute(
                'INSERT INTO bookmarks (article_id, created_at) VALUES (?, ?)',
                [id, Date.now()]
            );
            bookmarked = true;
        }
        const rows = await tx.select<BookmarkRow>(
            'SELECT article_id FROM bookmarks ORDER BY created_at ASC, article_id ASC'
        );
        return {
            bookmarked,
            bookmarks: rows.map((r) => r.article_id),
        };
    });
}

export async function replaceBookmarks(articleIds: readonly string[] | null | undefined): Promise<void> {
    const db = await getDatabase();
    const baseTime = Date.now();
    await db.transaction(async (tx) => {
        await tx.execute('DELETE FROM bookmarks');
        const seen = new Set<string>();
        let idx = 0;
        for (const rawId of articleIds || []) {
            if (typeof rawId !== 'string' || !rawId || seen.has(rawId)) continue;
            seen.add(rawId);
            await tx.execute(
                'INSERT INTO bookmarks (article_id, created_at) VALUES (?, ?)',
                [rawId, baseTime + idx]
            );
            idx += 1;
        }
    });
}
