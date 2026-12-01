import { compareByPubDateDesc } from './dateUtils';

/**
 * Extracts the underlying article from either a clustered feed entry
 * (`{ id, primary, related, ... }`) or a plain article object.
 */
export function getEntryArticle(entry) {
  return entry?.primary || entry || null;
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
    const article = getEntryArticle(entry);
    const id = article?.id ?? entry?.id;
    if (id !== undefined && id !== null && readSet.has(id)) {
      read.push(entry);
    } else {
      unread.push(entry);
    }
  }

  unread.sort(compareFeedEntriesByLatest);
  read.sort(compareFeedEntriesByLatest);

  return { unread, read };
}
