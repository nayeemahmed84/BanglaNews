export interface ArticleRevision {
  title: string;
  content: string;
  updatedAt: number;
}

export interface NewsArticle {
  id: string;
  title: string;
  link: string;
  pubDate: Date | string | null;
  isDateUnknown?: boolean;
  content: string;
  shortContent?: string;
  image?: string | null;
  source: string;
  sourceId?: string;
  sourceColor?: string;
  category?: string;
  sentiment?: 'positive' | 'neutral' | 'negative' | string;
  summary?: string | null;
  isNew?: boolean;
  isCached?: boolean;
  isRead?: boolean;
  isUpdated?: boolean;
  isBookmarked?: boolean;
  coverageCount?: number;
  coverageSources?: string[];
  showCoverageBadge?: boolean;
  isNearDuplicate?: boolean;
  nearDuplicateSimilarity?: number;
  nearDuplicateOf?: string;
  revisions?: ArticleRevision[];
  contentHtml?: string;
  fetchedAt?: number;
  cachedAt?: number;
  author?: string | null;
  guid?: string;
  [key: string]: unknown;
}

export interface FeedOption {
  url: string;
  title: string;
  itemCount: number;
  sampleHeadlines: string[];
}

export interface NewsSource {
  id: string;
  name: string;
  url: string | null;
  homepage?: string;
  color: string;
  fetchMode?: 'rss' | 'scrape' | 'google-news';
  articleCount?: number;
  sampleHeadlines?: string[];
  availableFeeds?: FeedOption[];
  enabled?: boolean;
  category?: string;
  [key: string]: unknown;
}

export interface AppSettings {
  sources?: NewsSource[];
  enabledSources?: string[];
  theme?: 'light' | 'dark' | 'sepia' | 'system' | string;
  fontSize?: number;
  viewDensity?: 'compact' | 'comfortable' | 'spacious' | string;
  autoRefresh?: boolean;
  refreshInterval?: number;
  enableClustering?: boolean;
  showSourceReliability?: boolean;
  itemsPerPage?: number;
  defaultCategory?: string;
  trackReadArticles?: boolean;
  fontFamily?: string;
  cacheEnabled?: boolean;
  imagePreloading?: boolean;
  newsRetentionDays?: number;
  customProxyUrl?: string;
  [key: string]: unknown;
}

export interface ReadingHistoryRecord {
  id: string;
  readAt: string | null;
  dateKey: string | null;
  category: string | null;
  source: string | null;
  sourceId: string | null;
  title?: string;
  link?: string;
}

export interface ReadingHistory {
  version: number;
  records: Record<string, ReadingHistoryRecord>;
}

export interface SourceStatus {
  id: string;
  name: string;
  status: 'ok' | 'error' | 'empty' | 'skipped' | string;
  count: number;
  error?: string | null;
  durationMs?: number;
  mode?: string;
}

export interface FailedSource {
  id: string;
  name: string;
  error: string;
}

export type SourceFetcher = (
  source: NewsSource,
  options?: { signal?: AbortSignal; timeoutMs?: number }
) => Promise<NewsArticle[]>;

export interface FetchOptions {
  signal?: AbortSignal;
  concurrency?: number;
  sourceFetcher?: SourceFetcher;
  timeoutMs?: number;
}

export interface FetchResult {
  items: NewsArticle[];
  sourceStatuses: SourceStatus[];
  failedSources: FailedSource[];
}
