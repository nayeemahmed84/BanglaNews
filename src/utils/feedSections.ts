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

export interface PartitionAndSortOptions<T extends FeedEntry> {
  unreadComparator?: (a: T, b: T) => number;
}

/**
 * Partitions feed entries into `unread` and `read` arrays based on `readIds`.
 * By default both arrays are sorted by latest publication date first; an optional
 * `unreadComparator` can be supplied (e.g. dynamic user-interest ranking).
 *
 * A clustered card is placed in `read` when its primary (displayed) article
 * has been marked as read (or when all articles in the card are read), so
 * already-read cards never remain in the Unread section with a "পড়া হয়েছে" badge.
 * Users can still expand related sources from the Read section.
 */
export function partitionAndSortFeedEntries<T extends FeedEntry>(
  entries: T[] | null | undefined,
  readIds: Set<string> | Iterable<string> | null | undefined,
  options?: PartitionAndSortOptions<T>
): { unread: T[]; read: T[] } {
  const list = Array.isArray(entries) ? entries : [];
  const readSet = readIds instanceof Set ? readIds : new Set<string>(readIds || []);

  const unread: T[] = [];
  const read: T[] = [];

  const isArticleRead = (article: FeedArticleLike | null | undefined): boolean =>
    Boolean(
      article &&
        ((article.id !== undefined && article.id !== null && readSet.has(article.id)) ||
          article.isRead === true)
    );

  for (const entry of list) {
    const primary = getEntryArticle(entry);
    const articles = getEntryArticles(entry);
    const validArticles = articles.filter(
      (article): article is FeedArticleLike =>
        Boolean(article && article.id !== undefined && article.id !== null)
    );

    const isPrimaryRead = Boolean(primary && isArticleRead(primary));
    const isEntryRead =
      isPrimaryRead ||
      (validArticles.length > 0
        ? validArticles.every((article) => isArticleRead(article))
        : Boolean(
            (entry?.id !== undefined && entry?.id !== null && readSet.has(entry.id)) ||
              ('isRead' in (entry || {}) && (entry as FeedArticleLike).isRead === true)
          ));

    if (isEntryRead) {
      read.push(entry);
    } else {
      unread.push(entry);
    }
  }

  unread.sort(options?.unreadComparator ?? compareFeedEntriesByLatest);
  read.sort(compareFeedEntriesByLatest);

  return { unread, read };
}
