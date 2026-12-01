import { compareByPubDateDesc } from './dateUtils';

/**
 * Extracts the primary underlying article from either a clustered feed entry
 * (`{ id, primary, related, ... }`) or a plain article object.
 */
export function getEntryArticle(entry) {
  return entry?.primary || entry || null;
}

/**
 * Extracts all articles belonging to a feed entry (primary + related for clusters,
 * or a single-element array for plain/non-clustered entries).
 */
export function getEntryArticles(entry) {
  if (!entry) return [];
  if (entry.primary) {
    const related = Array.isArray(entry.related) ? entry.related.filter(Boolean) : [];
    return [entry.primary, ...related];
  }
  return [entry];
}

/**
 * Deterministic descending comparator for feed entries (clustered or plain).
 * Newest publication dates sort first; unknown dates sort last.
 */
export function compareFeedEntriesByLatest(a, b) {
  return compareByPubDateDesc(getEntryArticle(a), getEntryArticle(b));
}

/**
 * Partitions feed entries into `unread` and `read` arrays based on `readIds`,
 * sorting both arrays by latest publication date first.
 *
 * A clustered card is placed in `read` only when all articles in that card
 * have been marked as read (so users can still see remaining unread sources
 * or use the card's "Mark all as read" action).
 *
 * @param {Array} entries - Clustered or plain feed entries
 * @param {Set<string>} readIds - Set of read article IDs
 * @returns {{ unread: Array, read: Array }}
 */
export function partitionAndSortFeedEntries(entries, readIds) {
  const list = Array.isArray(entries) ? entries : [];
  const readSet = readIds instanceof Set ? readIds : new Set(readIds || []);

  const unread = [];
  const read = [];

  for (const entry of list) {
    const articles = getEntryArticles(entry);
    const ids = articles
      .map((article) => article?.id)
      .filter((id) => id !== undefined && id !== null);

    const isEntryRead =
      ids.length > 0
        ? ids.every((id) => readSet.has(id))
        : entry?.id !== undefined && entry?.id !== null && readSet.has(entry.id);

    if (isEntryRead) {
      read.push(entry);
    } else {
      unread.push(entry);
    }
  }

  unread.sort(compareFeedEntriesByLatest);
  read.sort(compareFeedEntriesByLatest);

  return { unread, read };
}
