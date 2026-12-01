import { getDatabase } from '../index.js';

interface FollowedTopicRow {
    topic: string;
    [key: string]: unknown;
}

export async function getFollowedTopics(): Promise<string[]> {
    const db = await getDatabase();
    const rows = await db.select<FollowedTopicRow>(
        'SELECT topic FROM followed_topics ORDER BY created_at ASC, topic ASC'
    );
    return rows.map((row) => row.topic);
}

export async function addFollowedTopic(topic: string, createdAt: number = Date.now()): Promise<string[]> {
    const trimmed = String(topic || '').trim();
    if (!trimmed) return getFollowedTopics();
    const db = await getDatabase();
    await db.execute(
        'INSERT OR IGNORE INTO followed_topics (topic, created_at) VALUES (?, ?)',
        [trimmed, createdAt]
    );
    return getFollowedTopics();
}

export async function removeFollowedTopic(topic: string): Promise<string[]> {
    const db = await getDatabase();
    await db.execute('DELETE FROM followed_topics WHERE topic = ?', [String(topic)]);
    return getFollowedTopics();
}

export async function replaceFollowedTopics(topics: readonly string[] | null | undefined): Promise<void> {
    const db = await getDatabase();
    const baseTime = Date.now();
    await db.transaction(async (tx) => {
        await tx.execute('DELETE FROM followed_topics');
        const seen = new Set<string>();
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
