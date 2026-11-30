import { getDatabase } from '../index.js';

export async function getBookmarks() {
    const db = await getDatabase();
    const rows = await db.select(
        'SELECT article_id FROM bookmarks ORDER BY created_at ASC, article_id ASC'
    );
    return rows.map((row) => row.article_id);
}

export async function addBookmark(articleId, createdAt = Date.now()) {
    const id = String(articleId);
    const db = await getDatabase();
    await db.execute(
        'INSERT OR IGNORE INTO bookmarks (article_id, created_at) VALUES (?, ?)',
        [id, createdAt]
    );
}

export async function removeBookmark(articleId) {
    const id = String(articleId);
    const db = await getDatabase();
    await db.execute('DELETE FROM bookmarks WHERE article_id = ?', [id]);
}

export async function toggleBookmark(articleId) {
    const id = String(articleId);
    const db = await getDatabase();
    return db.transaction(async (tx) => {
        const existing = await tx.select(
            'SELECT article_id FROM bookmarks WHERE article_id = ?',
            [id]
        );
        let bookmarked;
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
        const rows = await tx.select(
            'SELECT article_id FROM bookmarks ORDER BY created_at ASC, article_id ASC'
        );
        return {
            bookmarked,
            bookmarks: rows.map((r) => r.article_id),
        };
    });
}

export async function replaceBookmarks(articleIds) {
    const db = await getDatabase();
    const baseTime = Date.now();
    await db.transaction(async (tx) => {
        await tx.execute('DELETE FROM bookmarks');
        const seen = new Set();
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
