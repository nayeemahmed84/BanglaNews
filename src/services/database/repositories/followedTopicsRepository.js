import { getDatabase } from '../index.js';

export async function getFollowedTopics() {
    const db = await getDatabase();
    const rows = await db.select(
        'SELECT topic FROM followed_topics ORDER BY created_at ASC, topic ASC'
    );
    return rows.map((row) => row.topic);
}

export async function addFollowedTopic(topic, createdAt = Date.now()) {
    const trimmed = String(topic || '').trim();
    if (!trimmed) return getFollowedTopics();
    const db = await getDatabase();
    await db.execute(
        'INSERT OR IGNORE INTO followed_topics (topic, created_at) VALUES (?, ?)',
        [trimmed, createdAt]
    );
    return getFollowedTopics();
}

export async function removeFollowedTopic(topic) {
    const db = await getDatabase();
    await db.execute('DELETE FROM followed_topics WHERE topic = ?', [String(topic)]);
    return getFollowedTopics();
}

export async function replaceFollowedTopics(topics) {
    const db = await getDatabase();
    const baseTime = Date.now();
    await db.transaction(async (tx) => {
        await tx.execute('DELETE FROM followed_topics');
        const seen = new Set();
        let idx = 0;
        for (const rawTopic of topics || []) {
            if (typeof rawTopic !== 'string') continue;
            const trimmed = rawTopic.trim();
            if (!trimmed || seen.has(trimmed)) continue;
            seen.add(trimmed);
            await tx.execute(
                'INSERT INTO followed_topics (topic, created_at) VALUES (?, ?)',
                [trimmed, baseTime + idx]
            );
            idx += 1;
        }
    });
}
