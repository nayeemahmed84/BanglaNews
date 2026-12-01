import { compareByPubDateDesc, type DateLikeItem } from './dateUtils';

export interface FeedArticleLike extends DateLikeItem {
  id?: string;
  [key: string]: unknown;
}

export interface ClusteredFeedEntry<T extends FeedArticleLike = FeedArticleLike> {
  id?: string;
  primary: T;
  related?: T[];
  count?: number;
  isCluster?: boolean;
  [key: string]: unknown;
}

export type FeedEntry<T extends FeedArticleLike = FeedArticleLike> = ClusteredFeedEntry<T> | T;

/**
 * Extracts the primary underlying article from either a clustered feed entry
 * (`{ id, primary, related, ... }`) or a plain article object.
 */
export function getEntryArticle<T extends FeedArticleLike>(
  entry: FeedEntry<T> | null | undefined
): T | null {
  if (!entry) return null;
  if ('primary' in entry && entry.primary) {
    return entry.primary as T;
  }
  return entry as T;
}

/**
 * Extracts all articles belonging to a feed entry (primary + related for clusters,
 * or a single-element array for plain/non-clustered entries).
 */
export function getEntryArticles<T extends FeedArticleLike>(
  entry: FeedEntry<T> | null | undefined
): T[] {
  if (!entry) return [];
  if ('primary' in entry && entry.primary) {
    const related = Array.isArray(entry.related) ? (entry.related.filter(Boolean) as T[]) : [];
    return [entry.primary as T, ...related];
  }
  return [entry as T];
}

/**
 * Deterministic descending comparator for feed entries (clustered or plain).
 * Newest publication dates sort first; unknown dates sort last.
 */
export function compareFeedEntriesByLatest<T extends FeedArticleLike>(
  a: FeedEntry<T> | null | undefined,
  b: FeedEntry<T> | null | undefined
): number {
  return compareByPubDateDesc(getEntryArticle(a), getEntryArticle(b));
}

/**
 * Partitions feed entries into `unread` and `read` arrays based on `readIds`,
 * sorting both arrays by latest publication date first.
 *
 * A clustered card is placed in `read` only when all articles in that card
 * have been marked as read (so users can still see remaining unread sources
 * or use the card's "Mark all as read" action).
 */
export function partitionAndSortFeedEntries<T extends FeedEntry>(
  entries: T[] | null | undefined,
  readIds: Set<string> | Iterable<string> | null | undefined
): { unread: T[]; read: T[] } {
  const list = Array.isArray(entries) ? entries : [];
  const readSet = readIds instanceof Set ? readIds : new Set<string>(readIds || []);

  const unread: T[] = [];
  const read: T[] = [];

  for (const entry of list) {
    const articles = getEntryArticles(entry);
    const ids = articles
      .map((article) => article?.id)
      .filter((id): id is string => id !== undefined && id !== null);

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
