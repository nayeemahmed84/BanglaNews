import React, { useState, useEffect, useCallback, useMemo, useRef, lazy } from 'react';
import Header from './components/Header';
import FilterBar from './components/FilterBar';
import NewsCard from './components/NewsCard';
import TrendingBar from './components/TrendingBar';
import LazyFeatureBoundary from './components/LazyFeatureBoundary';
import { fetchNewsWithStatus, searchAllSources, DEFAULT_SOURCES } from './services/newsService';
import { setCustomProxyUrl } from './services/scraperHttp';
import { getValidTimestamp, MAX_AGE_DAYS, normalizeNewsRetentionDays } from './utils/dateUtils';
import { partitionAndSortFeedEntries, compareFeedEntriesByLatest, getEntryArticles } from './utils/feedSections';
import { applyDocumentTheme } from './utils/themeUtils';
import { SkipLink } from './utils/accessibility';
import { DIGEST_CATEGORY_IDS, normalizeCategoryId } from './utils/categories';
import { filterAndRankArticles, matchesAnyTopic } from './utils/searchUtils';
import {
  createEmptyHistory,
  loadReadingHistoryAsync,
  recordArticleReadAsync,
  recordArticlesReadAsync,
  clearReadingHistoryAsync,
  getReadIdsSet
} from './services/readingHistory';
import { getDatabase } from './services/database/index.js';
import { runLegacyStorageCutover } from './services/database/legacyCutover.js';
import {
  PREFERENCE_KEYS,
  getPreference,
  setPreference,
  getSettings,
  saveSettings,
} from './services/database/repositories/preferencesRepository.js';
import {
  getBookmarks,
  toggleBookmark as toggleBookmarkInDb,
} from './services/database/repositories/bookmarksRepository.js';
import {
  getFollowedTopics,
  addFollowedTopic,
  removeFollowedTopic,
} from './services/database/repositories/followedTopicsRepository.js';
import {
  getFreshCachedArticles,
  upsertArticles,
  updateArticleImage,
  markArticleOpened,
  markArticlesOpened,
  mergeFetchedArticles,
  scheduleGradualArticlePruning,
} from './services/database/repositories/articlesRepository.js';
import { scrapeImagesForArticles, pruneImageMemoryCache } from './services/imageScraper';
import { getOfflineArticles } from './services/offlineStorage';
import { findNewlyArrivedRelatedReadArticles } from './utils/storyClustering';
import { useClusteredNews, type FeedEntry } from './hooks/useClusteredNews';
import VirtualizedFeedGrid from './components/VirtualizedFeedGrid';
import StoryCluster, { type NewsCluster } from './components/StoryCluster';
import { getTrendingTopics, pruneSummaryMemoryCache } from './utils/textAnalysis';
import { extractTrendingEntities } from './utils/banglaNer';
import { analyzeArticleIntelligence } from './utils/feedIntelligence';
import {
  getCachedLocalAiConfig,
  loadLocalAiConfig,
  saveLocalAiConfig,
  subscribeLocalAiConfig,
} from './services/localAi/config';
import NewsTicker from './components/NewsTicker';
import UpdateBanner from './components/UpdateBanner';
import { RefreshCw, LayoutGrid, Wifi, WifiOff, Loader, ChevronUp, BookOpen, Newspaper, CheckCircle2, Clock, Sparkles } from 'lucide-react';
import {
  createEmptyInterestProfile,
  loadInterestProfile,
  saveInterestProfile,
  applyEngagementToProfile,
  applyQuickSkipToProfile,
  applyBookmarkToProfile,
  scoreFeedEntryInterest,
  rankFeedEntriesByInterest,
  type UserInterestProfile,
  type ArticleEngagementSignal,
  type UnreadSortMode,
} from './services/interestProfile';
import type { AppSettings, NewsArticle, NewsSource, ReadingHistory } from './types';
import './App.css';

interface FailedSourceEntry {
  sourceId?: string;
  sourceName?: string;
  name?: string;
  ok?: boolean;
  count?: number;
  error?: string | null;
}

interface SourceStatusEntry {
  sourceId?: string;
  sourceName?: string;
  id?: string;
  ok?: boolean;
  count?: number;
  error?: string | null;
  fetchMode?: string | null;
}

// Lazy-loaded user-triggered features (keeps Readability, ShareCard, StatsModal, etc. out of the initial bundle)
const NewsModal = lazy(() => import('./components/NewsModal'));
const Settings = lazy(() => import('./components/Settings'));
const StatsModal = lazy(() => import('./components/StatsModal'));
const TopicManager = lazy(() => import('./components/TopicManager'));
const KeyboardShortcuts = lazy(() => import('./components/KeyboardShortcuts'));
const DailyDigest = lazy(() => import('./components/DailyDigest'));
const SearchModal = lazy(() => import('./components/SearchModal'));
const ShareCard = lazy(() => import('./components/ShareCard'));

const DEFAULT_SETTINGS: AppSettings = {
  sources: DEFAULT_SOURCES as NewsSource[],
  enabledSources: (DEFAULT_SOURCES as NewsSource[]).map(s => s.id),
  theme: 'light',
  fontSize: 16,
  viewDensity: 'comfortable',
  autoRefresh: true,
  showSourceReliability: true,
  enableClustering: true,
  refreshInterval: 300000,
  itemsPerPage: 20,
  defaultCategory: 'All',
  trackReadArticles: true,
  newsRetentionDays: MAX_AGE_DAYS,
  fontFamily: 'Inter'
};

function App() {
  // Async SQLite hydration gating
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [storageWriteError, setStorageWriteError] = useState<string | null>(null);
  const [hydrationAttempt, setHydrationAttempt] = useState(0);

  // Settings state (single source of truth for theme and all preferences; hydrated from SQLite)
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showTopicManager, setShowTopicManager] = useState(false);
  const [showDigest, setShowDigest] = useState(false);
  const [showSearch, setShowSearch] = useState(false);

  // Followed Topics state (hydrated from SQLite)
  const [followedTopics, setFollowedTopics] = useState<string[]>([]);

  // Adaptive user interest profile & unread sort mode (hydrated from SQLite)
  const [interestProfile, setInterestProfile] = useState<UserInterestProfile>(() => createEmptyInterestProfile());
  const interestProfileRef = useRef<UserInterestProfile>(interestProfile);
  const [unreadSortMode, setUnreadSortMode] = useState<UnreadSortMode>('interest');

  const [allNews, setAllNews] = useState<NewsArticle[]>([]);
  const [filteredNews, setFilteredNews] = useState<NewsArticle[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingImages, setLoadingImages] = useState(false);
  const [backgroundRefreshing, setBackgroundRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedSources, setFailedSources] = useState<FailedSourceEntry[]>([]);
  const [sourceStatuses, setSourceStatuses] = useState<SourceStatusEntry[]>([]);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(() => normalizeCategoryId(DEFAULT_SETTINGS.defaultCategory));
  const [selectedNews, setSelectedNews] = useState<NewsArticle | null>(null);
  const [shareCardNews, setShareCardNews] = useState<NewsArticle | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(Boolean(DEFAULT_SETTINGS.autoRefresh));
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [unreadPage, setUnreadPage] = useState(1);
  const [readPage, setReadPage] = useState(1);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [lastVisitTime, setLastVisitTime] = useState(() => Date.now());
  const [offlineNews, setOfflineNews] = useState<NewsArticle[]>([]);

  // View mode state (grid vs list; hydrated from SQLite)
  const [viewMode, setViewMode] = useState('grid');

  const toggleViewMode = useCallback(async () => {
    const next = viewMode === 'grid' ? 'list' : 'grid';
    try {
      await setPreference(PREFERENCE_KEYS.VIEW_MODE, next);
      setViewMode(next);
      setStorageWriteError(null);
    } catch (err) {
      console.error('Failed to persist view mode:', err);
      setStorageWriteError('ভিউ মোড সংরক্ষণ করা যায়নি। দয়া করে আবার চেষ্টা করুন।');
    }
  }, [viewMode]);

  const [readingHistoryState, setReadingHistoryState] = useState<{
    history: ReadingHistory;
    corrupted: boolean;
    migrated: boolean;
  }>(() => ({
    history: createEmptyHistory(),
    corrupted: false,
    migrated: false
  }));
  const readingHistory = readingHistoryState.history;
  const historyCorrupted = readingHistoryState.corrupted;
  const readIds = useMemo<Set<string>>(() => getReadIdsSet(readingHistory), [readingHistory]);

  const handleClearHistory = useCallback(async () => {
    try {
      const empty = await clearReadingHistoryAsync();
      // Clear corrupted flag on migration marker if present
      const marker = (await getPreference(PREFERENCE_KEYS.LEGACY_USER_DATA_MIGRATED, null)) as Record<string, unknown> | null;
      if (marker && marker.historyCorrupted) {
        await setPreference(PREFERENCE_KEYS.LEGACY_USER_DATA_MIGRATED, {
          ...marker,
          historyCorrupted: false,
        });
      }
      setReadingHistoryState({ history: empty, corrupted: false, migrated: false });
      setStorageWriteError(null);
    } catch (err) {
      console.error('Failed to clear reading history:', err);
      setStorageWriteError('পঠিত ইতিহাস মুছতে ব্যর্থ হয়েছে।');
      throw err;
    }
  }, []);

  // Bookmarks state (hydrated from SQLite)
  const [bookmarks, setBookmarks] = useState<Set<string>>(() => new Set());

  // Calm Mode (Pillar 4 local AI mood filter: hides distressing/violent/accident news)
  const [calmModeEnabled, setCalmModeEnabled] = useState<boolean>(() => getCachedLocalAiConfig().calmModeEnabled);
  const [hiddenDistressingCount, setHiddenDistressingCount] = useState<number>(0);

  useEffect(() => {
    let active = true;
    loadLocalAiConfig()
      .then((cfg) => {
        if (active) setCalmModeEnabled(Boolean(cfg.calmModeEnabled));
      })
      .catch(() => {});
    const unsub = subscribeLocalAiConfig((cfg) => {
      if (active) setCalmModeEnabled(Boolean(cfg.calmModeEnabled));
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleToggleCalmMode = useCallback(() => {
    setCalmModeEnabled((prev) => {
      const next = !prev;
      void saveLocalAiConfig({ calmModeEnabled: next });
      return next;
    });
  }, []);

  // Calculate trending entities (NER) and topics from allNews
  const trendingEntities = useMemo(() => {
    return extractTrendingEntities(allNews, 8);
  }, [allNews]);

  const trendingTopics = useMemo(() => {
    return trendingEntities.length > 0
      ? trendingEntities.map((e) => e.text)
      : getTrendingTopics(allNews);
  }, [trendingEntities, allNews]);

  // Keep latest allNews in a ref so stable callbacks (like toggleBookmark) can look up articles
  const allNewsRef = useRef<NewsArticle[]>(allNews);
  useEffect(() => {
    allNewsRef.current = allNews;
  }, [allNews]);

  const toggleBookmark = useCallback(async (newsId: string) => {
    try {
      const result = await toggleBookmarkInDb(newsId);
      setBookmarks(new Set(result.bookmarks));
      setStorageWriteError(null);

      // Learn strong positive interest signal when user bookmarks a card from the feed
      if (result.bookmarked) {
        const bookmarkedArticle = allNewsRef.current.find((a) => a.id === newsId);
        if (bookmarkedArticle) {
          const updatedProfile = applyBookmarkToProfile(interestProfileRef.current, bookmarkedArticle);
          interestProfileRef.current = updatedProfile;
          setInterestProfile(updatedProfile);
          saveInterestProfile(updatedProfile).catch((err) => {
            console.error('Failed to persist bookmark interest update:', err);
          });
        }
      }
    } catch (err) {
      console.error('Failed to toggle bookmark:', err);
      setStorageWriteError('বুকমার্ক সংরক্ষণ করা যায়নি। দয়া করে আবার চেষ্টা করুন।');
    }
  }, []);

  // Handle settings changes (serialized write queue so rapid slider/toggle changes never overwrite each other)
  const latestSettingsRef = React.useRef<AppSettings>(settings);
  const settingsSaveQueueRef = React.useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    latestSettingsRef.current = settings;
  }, [settings]);

  const handleSettingsChange = useCallback((newSettings: Partial<AppSettings>) => {
    const prevCommitted = latestSettingsRef.current;
    const merged = { ...prevCommitted, ...newSettings };
    latestSettingsRef.current = merged;

    const persistTask = settingsSaveQueueRef.current.then(async () => {
      try {
        await saveSettings(merged);
        setSettings(merged);

        // Apply settings immediately
        if (newSettings.autoRefresh !== undefined) setAutoRefresh(newSettings.autoRefresh);
        if (newSettings.defaultCategory) setSelectedCategory(normalizeCategoryId(newSettings.defaultCategory));

        // Apply theme from authoritative settings state
        applyDocumentTheme(merged.theme);

        // Apply font family
        if (merged.fontFamily) {
          document.body.style.fontFamily = merged.fontFamily;
        }
        setStorageWriteError(null);
        return true;
      } catch (err) {
        console.error('Failed to save settings:', err);
        latestSettingsRef.current = prevCommitted;
        setSettings(prevCommitted);
        setStorageWriteError('সেটিংস সংরক্ষণ করা যায়নি। পূর্বের সেটিংস অপরিবর্তিত রয়েছে।');
        return false;
      }
    });

    settingsSaveQueueRef.current = persistTask.catch(() => {});
    return persistTask;
  }, []);

  const handleToggleTheme = useCallback(() => {
    void handleSettingsChange({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
  }, [handleSettingsChange, settings.theme]);

  // Apply authoritative theme on startup and whenever settings.theme changes
  useEffect(() => {
    applyDocumentTheme(settings.theme);
  }, [settings.theme]);

  // Apply font family on mount and whenever settings change
  useEffect(() => {
    if (settings.fontFamily) {
      document.body.style.fontFamily = settings.fontFamily;
    }
  }, [settings.fontFamily]);

  const handleAddTopic = useCallback(async (topic: string) => {
    const trimmed = String(topic || '').trim();
    if (!trimmed || followedTopics.includes(trimmed)) return;
    try {
      const updated = await addFollowedTopic(trimmed);
      setFollowedTopics(updated);
      setStorageWriteError(null);
    } catch (err) {
      console.error('Failed to add followed topic:', err);
      setStorageWriteError('টপিক সংরক্ষণ করা যায়নি।');
    }
  }, [followedTopics]);

  const handleRemoveTopic = useCallback(async (topic: string) => {
    try {
      const updated = await removeFollowedTopic(topic);
      setFollowedTopics(updated);
      setStorageWriteError(null);
    } catch (err) {
      console.error('Failed to remove followed topic:', err);
      setStorageWriteError('টপিক মুছতে ব্যর্থ হয়েছে।');
    }
  }, []);

  // Hydrate persistent user data from SQLite once on startup (with one-time legacy migration)
  useEffect(() => {
    let cancelled = false;

    const hydrateStorage = async () => {
      setStorageError(null);
      try {
        await getDatabase();
        let migration: { migrated: boolean; historyCorrupted: boolean; corruptedKeys: string[] } = {
          migrated: false,
          historyCorrupted: false,
          corruptedKeys: []
        };
        try {
          migration = await runLegacyStorageCutover({ defaultSettings: DEFAULT_SETTINGS } as Parameters<typeof runLegacyStorageCutover>[0]);
          if (migration.corruptedKeys?.length > 0 && !cancelled) {
            setStorageWriteError(
              `পূর্বের কিছু ত্রুটিপূর্ণ ডেটা স্থানান্তর করা যায়নি (${migration.corruptedKeys.join(', ')})। ডিফল্ট মান ব্যবহার করা হচ্ছে।`
            );
          }
        } catch (cutoverErr) {
          console.error('Legacy storage cutover failed:', cutoverErr);
          if (!cancelled) {
            setStorageWriteError('পূর্বের ডেটা স্থানান্তর সম্পূর্ণ হয়নি। পূর্বের ডেটা অক্ষত রাখা হয়েছে।');
          }
        }

        const [
          hydratedSettings,
          hydratedTopics,
          hydratedBookmarks,
          hydratedViewMode,
          hydratedLastVisit,
          hydratedHistory,
          hydratedInterestProfile,
          hydratedUnreadSortMode,
        ] = await Promise.all([
          getSettings(DEFAULT_SETTINGS),
          getFollowedTopics(),
          getBookmarks(),
          getPreference(PREFERENCE_KEYS.VIEW_MODE),
          getPreference(PREFERENCE_KEYS.LAST_VISIT_TIME, null),
          loadReadingHistoryAsync(),
          loadInterestProfile(),
          getPreference<UnreadSortMode | null>(PREFERENCE_KEYS.UNREAD_SORT_MODE, null),
        ]);

        if (cancelled) return;

        const hydratedBookmarkSet = new Set(hydratedBookmarks);
        const hydratedReadIds = getReadIdsSet(hydratedHistory.history);

        latestSettingsRef.current = hydratedSettings;
        stateRef.current = {
          ...stateRef.current,
          settings: hydratedSettings,
          bookmarks: hydratedBookmarkSet,
          readingHistory: hydratedHistory.history,
          readIds: hydratedReadIds,
        };
        setSettings(hydratedSettings);
        setSelectedCategory(normalizeCategoryId(hydratedSettings.defaultCategory));
        setAutoRefresh(Boolean(hydratedSettings.autoRefresh));
        applyDocumentTheme(hydratedSettings.theme);
        if (hydratedSettings.fontFamily) {
          document.body.style.fontFamily = hydratedSettings.fontFamily;
        }
        setFollowedTopics(hydratedTopics);
        setBookmarks(hydratedBookmarkSet);
        setViewMode(hydratedViewMode === 'list' ? 'list' : 'grid');
        interestProfileRef.current = hydratedInterestProfile;
        setInterestProfile(hydratedInterestProfile);
        setUnreadSortMode(hydratedUnreadSortMode === 'latest' ? 'latest' : 'interest');
        setLastVisitTime(
          Number.isFinite(Number(hydratedLastVisit)) && Number(hydratedLastVisit) > 0
            ? Number(hydratedLastVisit)
            : Date.now()
        );
        setReadingHistoryState({
          history: hydratedHistory.history,
          corrupted: Boolean(migration.historyCorrupted),
          migrated: Boolean(migration.migrated),
        });

        // Persist current visit timestamp for next session
        await setPreference(PREFERENCE_KEYS.LAST_VISIT_TIME, Date.now());

        if (!cancelled) {
          setStorageReady(true);
        }
      } catch (err) {
        if (cancelled) return;
        console.error('SQLite initialization/hydration failed:', err);
        setStorageError(
          (err as { message?: string } | null)?.message || 'স্থানীয় ডেটাবেস চালু করা যায়নি। দয়া করে আবার চেষ্টা করুন।'
        );
      }
    };

    hydrateStorage();
    return () => {
      cancelled = true;
    };
  }, [hydrationAttempt]);

  // Update a single article's image in SQLite and runtime state
  const handleImageFound = useCallback((articleId: string, imageUrl: string) => {
    setAllNews(prev =>
      prev.map(article =>
        article.id === articleId ? { ...article, image: imageUrl } : article
      )
    );
    updateArticleImage(articleId, imageUrl).catch((err) => {
      console.error('Failed to persist scraped image URL:', err);
    });
  }, []);

  // Scrape missing images in background
  const scrapeImages = useCallback(async (articles: NewsArticle[]) => {
    const needsImages = articles.filter(a => !a.image && a.link).length;
    if (needsImages === 0) return;

    setLoadingImages(true);
    await scrapeImagesForArticles(articles, handleImageFound);
    setLoadingImages(false);
  }, [handleImageFound]);

  // Stable ref for accessing latest state in callbacks without re-creating them
  const stateRef = React.useRef({ readIds, settings, allNews, readingHistory, bookmarks });
  useEffect(() => {
    stateRef.current = { readIds, settings, allNews, readingHistory, bookmarks };
    setCustomProxyUrl(settings.customProxyUrl);
  }, [readIds, settings, allNews, readingHistory, bookmarks]);

  // Auto-mark newly arrived articles as read if they cluster with a story the user already read
  const applyAutoReadForRelatedArrivals = useCallback(async (prevNews: NewsArticle[], mergedData: NewsArticle[]): Promise<NewsArticle[]> => {
    const {
      readIds: latestReadIds,
      readingHistory: currentHistory,
      settings: latestSettings,
    } = stateRef.current;

    if (
      !latestSettings?.enableClustering ||
      !latestSettings?.trackReadArticles ||
      !latestReadIds ||
      latestReadIds.size === 0
    ) {
      return mergedData;
    }

    const prevIds = new Set((prevNews || []).map((a) => a?.id).filter(Boolean));
    const newlyArrivedIds = new Set(
      (mergedData || [])
        .filter((a) => a?.id && !prevIds.has(a.id))
        .map((a) => a.id)
    );

    const autoReadArticles: NewsArticle[] = findNewlyArrivedRelatedReadArticles(
      mergedData,
      latestReadIds,
      newlyArrivedIds,
      { prevArticles: prevNews }
    );

    if (autoReadArticles.length === 0) return mergedData;

    const autoReadIdSet = new Set(autoReadArticles.map((a) => a.id));

    try {
      const nextHistory = await recordArticlesReadAsync(currentHistory, autoReadArticles);
      const addedRecords: Record<string, (typeof nextHistory.records)[string]> = {};
      for (const article of autoReadArticles) {
        if (article?.id && nextHistory.records[article.id]) {
          addedRecords[article.id] = nextHistory.records[article.id];
        }
      }
      setReadingHistoryState((prev) => ({
        ...prev,
        corrupted: false,
        history: {
          version: nextHistory.version,
          records: {
            ...(prev.history?.records || {}),
            ...addedRecords,
          },
        },
      }));
    } catch (err) {
      console.error('Failed to auto-mark related arrivals as read:', err);
    }

    return mergedData.map((article) =>
      autoReadIdSet.has(article.id)
        ? { ...article, isNew: false, isCached: true, isRead: true }
        : article
    );
  }, []);

  const loadNews = useCallback(async (showLoading = true, isAutoRefresh = false) => {
    if (refreshAbortRef.current) {
      refreshAbortRef.current.abort();
    }
    const controller = new AbortController();
    refreshAbortRef.current = controller;

    let hasCachedRows = stateRef.current.allNews.length > 0;
    let baseNewsForMerge = stateRef.current.allNews;

    const retentionDays = normalizeNewsRetentionDays(settings.newsRetentionDays);
    const freshnessMs = retentionDays * 24 * 60 * 60 * 1000;
    const enabledIds = settings.enabledSources || [];
    const enabledSourcesList = (settings.sources || []).filter(source =>
      enabledIds.includes(source.id)
    );

    if (showLoading) {
      try {
        const rawFreshCache = await getFreshCachedArticles({ maxAgeMs: freshnessMs });
        if (controller.signal.aborted || refreshAbortRef.current !== controller) {
          return;
        }

        const { readIds: hydratedReadIds } = stateRef.current;
        const freshCache = rawFreshCache
          .filter((item) => !item.sourceId || enabledIds.includes(item.sourceId))
          .map((item) => ({
            ...item,
            isRead: hydratedReadIds.has(item.id) || Boolean(item.isRead),
          }));

        if (freshCache.length > 0) {
          hasCachedRows = true;
          baseNewsForMerge = freshCache;
          setAllNews(freshCache);
          setLoading(false);
          setBackgroundRefreshing(true);
        } else {
          hasCachedRows = false;
          setLoading(true);
        }
      } catch (dbErr) {
        // Distinguish DB failure from empty cache: never destructively clear the cache on DB error
        console.error('SQLite feed cache read error:', dbErr);
        setStorageWriteError('সংরক্ষিত সংবাদ ক্যাশ পড়তে সমস্যা হয়েছে।');
        if (!hasCachedRows) {
          setLoading(true);
        }
      }
    }

    try {
      setProgress({ current: 0, total: enabledSourcesList.length });
      setFailedSources([]);

      const { items: data, sourceStatuses: statuses, failedSources: failed } = await fetchNewsWithStatus(
        enabledSourcesList as Parameters<typeof fetchNewsWithStatus>[0],
        (current: number, total: number) => {
          if (!controller.signal.aborted && refreshAbortRef.current === controller) {
            setProgress({ current, total });
          }
        },
        { signal: controller.signal, maxAgeDays: retentionDays }
      );

      if (controller.signal.aborted || refreshAbortRef.current !== controller) {
        return;
      }

      const filteredBySource = data.filter((item: NewsArticle) =>
        item.sourceId ? enabledIds.includes(item.sourceId) : false
      );

      setSourceStatuses(statuses || []);
      setFailedSources(failed);

      if (filteredBySource.length === 0 && failed.length > 0 && !hasCachedRows) {
        setError('কোনো সংবাদ উৎস থেকে খবর লোড করা যায়নি। দয়া করে আবার চেষ্টা করুন।');
      } else if (filteredBySource.length > 0 || !hasCachedRows) {
        const { readIds: latestReadIds, allNews: latestAllNews } = stateRef.current;
        const prevNews = latestAllNews.length > 0 ? latestAllNews : baseNewsForMerge;
        const mergedData = mergeFetchedArticles(prevNews, filteredBySource, {
          readIds: latestReadIds,
          isAutoRefresh,
        });
        const finalMergedData = await applyAutoReadForRelatedArrivals(prevNews, mergedData);

        try {
          await upsertArticles(finalMergedData, { retentionDays });
          if (controller.signal.aborted || refreshAbortRef.current !== controller) {
            return;
          }
          setAllNews(finalMergedData);
          setStorageWriteError(null);
          setError(null);
          setLastUpdated(new Date());
          if (!isAutoRefresh) {
            setUnreadPage(1);
            setReadPage(1);
          }
          setTimeout(() => scrapeImages(finalMergedData), 1000);
        } catch (dbWriteErr) {
          console.error('SQLite feed upsert failed:', dbWriteErr);
          setStorageWriteError('নতুন সংবাদ ডেটাবেসে সংরক্ষণ করা যায়নি।');
        }
      } else {
        // Feeds returned empty/failed while valid cached rows exist: keep showing cached rows
        setError(null);
      }
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError' || controller.signal.aborted) {
        return;
      }
      console.error('Fetch error:', err);
      if (!hasCachedRows) {
        setError('খবর লোড করতে সমস্যা হয়েছে। দয়া করে আবার চেষ্টা করুন।');
      }
    } finally {
      if (refreshAbortRef.current === controller) {
        if (showLoading) setLoading(false);
        setBackgroundRefreshing(false);
        setProgress({ current: 0, total: 0 });
      }
    }
  }, [scrapeImages, settings.sources, settings.enabledSources, settings.newsRetentionDays, applyAutoReadForRelatedArrivals]);

  // Targeted background fetch for newly added or edited sources
  const handleSourcesAdded = useCallback(async (addedSources: NewsSource[] = []) => {
    const list = Array.isArray(addedSources) ? addedSources.filter(Boolean) : [];
    if (list.length === 0) return;

    const retentionDays = normalizeNewsRetentionDays(stateRef.current.settings.newsRetentionDays);

    try {
      setBackgroundRefreshing(true);
      const { items: freshItems, sourceStatuses: newStatuses } = await fetchNewsWithStatus(
        list as Parameters<typeof fetchNewsWithStatus>[0],
        null,
        { maxAgeDays: retentionDays }
      );

      if (Array.isArray(newStatuses) && newStatuses.length > 0) {
        setSourceStatuses((prev) => {
          const byId = new Map((prev || []).map((st) => [st.sourceId, st]));
          for (const st of newStatuses) {
            if (st && st.sourceId) byId.set(st.sourceId, st);
          }
          return Array.from(byId.values());
        });
      }

      if (freshItems.length > 0) {
        const { readIds: latestReadIds, allNews: latestAllNews } = stateRef.current;
        const mergedData = mergeFetchedArticles(latestAllNews, freshItems, {
          readIds: latestReadIds,
          isAutoRefresh: true,
        });
        const finalMergedData = await applyAutoReadForRelatedArrivals(latestAllNews, mergedData);
        await upsertArticles(finalMergedData, { retentionDays });
        setAllNews(finalMergedData);
        setLastUpdated(new Date());
        setTimeout(() => scrapeImages(freshItems), 500);
      }
    } catch (err) {
      console.warn('Targeted fetch for added sources failed:', err);
    } finally {
      setBackgroundRefreshing(false);
    }
  }, [scrapeImages, applyAutoReadForRelatedArrivals]);

  // Initial load (gated on SQLite hydration completing)
  useEffect(() => {
    if (!storageReady) return;
    loadNews();
    return () => {
      refreshAbortRef.current?.abort();
    };
  }, [storageReady, loadNews]);

  // Gradually prune old (> retentionDays) unreferenced news rows and stale caches after launch
  // and periodically while the app stays open so SQLite and in-memory caches stay compact.
  useEffect(() => {
    if (!storageReady) return;

    const retentionDays = normalizeNewsRetentionDays(settings.newsRetentionDays);
    const maxAgeMs = retentionDays * 24 * 60 * 60 * 1000;

    const pruneInMemoryState = () => {
      const cutoffMs = Date.now() - maxAgeMs;
      const currentBookmarks = stateRef.current.bookmarks;
      let validIds: Set<string> | undefined;

      setAllNews((prev) => {
        const next = prev.filter((item) => {
          if (currentBookmarks.has(item.id)) return true;
          const ts = getValidTimestamp(item);
          if (ts !== null) return ts >= cutoffMs;
          const fallbackTs = item.cachedAt ?? item.fetchedAt;
          return typeof fallbackTs === 'number' ? fallbackTs >= cutoffMs : true;
        });
        validIds = new Set(next.map((a) => a.id));
        return next.length === prev.length ? prev : next;
      });

      pruneImageMemoryCache();
      pruneSummaryMemoryCache({ maxAgeMs, validArticleIds: validIds });
    };

    let cancelCurrent = scheduleGradualArticlePruning({
      retentionDays,
      onCycleComplete: pruneInMemoryState,
    });

    // Re-run retention cleanup every 6 hours for long-running sessions
    const periodicTimer = setInterval(() => {
      cancelCurrent();
      cancelCurrent = scheduleGradualArticlePruning({
        retentionDays,
        initialDelayMs: 0,
        onCycleComplete: pruneInMemoryState,
      });
    }, 6 * 60 * 60 * 1000);

    return () => {
      clearInterval(periodicTimer);
      cancelCurrent();
    };
  }, [storageReady, settings.newsRetentionDays]);

  // Auto-refresh with jitter
  useEffect(() => {
    if (!storageReady || !autoRefresh) return;

    let timeoutId: ReturnType<typeof setTimeout>;
    const scheduleRefresh = () => {
      const jitter = Math.floor(Math.random() * 60000);
      const delay = (settings.refreshInterval ?? 300000) + jitter;

      console.log(`Next refresh scheduled in ${Math.round(delay / 1000)}s`);

      timeoutId = setTimeout(() => {
        loadNews(false, true);
        scheduleRefresh();
      }, delay);
    };
    scheduleRefresh();
    return () => clearTimeout(timeoutId);
  }, [storageReady, autoRefresh, loadNews, settings.refreshInterval]);

  // Fetch offline articles when category changes to 'Offline'
  useEffect(() => {
    if (!storageReady) return;
    if (selectedCategory === 'Offline') {
      let cancelled = false;
      const fetchOffline = async () => {
        try {
          const articles = await getOfflineArticles();
          if (!cancelled) {
            setOfflineNews(articles as unknown as NewsArticle[]);
            setStorageWriteError(null);
          }
        } catch (err) {
          console.error('Failed to load offline articles from SQLite:', err);
          if (!cancelled) {
            setStorageWriteError('অফলাইন আর্টিকেল লোড করতে ব্যর্থ হয়েছে।');
          }
        }
      };
      fetchOffline();
      return () => {
        cancelled = true;
      };
    } else {
      setOfflineNews([]); // Clear offline news if not in offline category
    }
  }, [selectedCategory, storageReady]);

  // Filter news when category or search changes
  useEffect(() => {
    let result = allNews;

    if (selectedCategory === 'Saved') {
      result = result.filter(item => bookmarks.has(item.id));
    } else if (selectedCategory === 'Offline') {
      result = offlineNews;
    } else if (selectedCategory === 'Following') {
      if (followedTopics.length > 0) {
        result = result.filter(item => matchesAnyTopic(item, followedTopics));
      } else {
        result = []; // No topics followed
      }
    } else if (selectedCategory !== 'All') {
      result = result.filter((item) => item.category === selectedCategory);
    }

    if (searchQuery.trim()) {
      result = filterAndRankArticles(result, searchQuery);
    }

    if (calmModeEnabled && selectedCategory !== 'Saved' && selectedCategory !== 'Offline') {
      let hidden = 0;
      result = result.filter((item) => {
        if (analyzeArticleIntelligence(item).mood === 'distressing') {
          hidden++;
          return false;
        }
        return true;
      });
      setHiddenDistressingCount(hidden);
    } else {
      setHiddenDistressingCount(0);
    }

    setFilteredNews(result);
  }, [searchQuery, selectedCategory, allNews, bookmarks, offlineNews, followedTopics, calmModeEnabled]);

  // Handle pagination reset on filter change
  useEffect(() => {
    setUnreadPage(1);
    setReadPage(1);
    // If user switches to Following and has no topics, prompt them
    if (selectedCategory === 'Following' && followedTopics.length === 0) {
      setShowTopicManager(true);
    }
  }, [searchQuery, selectedCategory, followedTopics.length]);

  // Cluster news off the main thread via Web Worker for large feeds
  const clusteredNews = useClusteredNews(
    filteredNews,
    Boolean(settings.enableClustering),
    selectedCategory,
    searchQuery,
    Boolean(settings.showSourceReliability)
  );

  const handleUnreadSortChange = useCallback((mode: UnreadSortMode) => {
    setUnreadSortMode(mode);
    setUnreadPage(1);
    setPreference(PREFERENCE_KEYS.UNREAD_SORT_MODE, mode).catch((err) => {
      console.error('Failed to persist unread sort mode:', err);
    });
  }, []);

  const handleEngagementSession = useCallback((signal: ArticleEngagementSignal) => {
    const updated = applyEngagementToProfile(interestProfileRef.current, signal);
    interestProfileRef.current = updated;
    setInterestProfile(updated);
    saveInterestProfile(updated).catch((err) => {
      console.error('Failed to persist user interest profile:', err);
    });
  }, []);

  // Partition into Unread (top) and Read (bottom)
  // Unread items sort dynamically by learned user interest (or latest first); Read items sort by latest first
  const { unread: unreadNews, read: readNews } = useMemo<{ unread: FeedEntry[]; read: FeedEntry[] }>(() => {
    const entries = clusteredNews as unknown as Parameters<typeof partitionAndSortFeedEntries>[0];
    if (unreadSortMode !== 'interest') {
      return partitionAndSortFeedEntries(entries, readIds) as unknown as {
        unread: FeedEntry[];
        read: FeedEntry[];
      };
    }

    const now = Date.now();
    const scoreCache = new Map<unknown, number>();
    const getScore = (entry: NonNullable<typeof entries>[number]) => {
      if (scoreCache.has(entry)) return scoreCache.get(entry)!;
      const articles = getEntryArticles(entry) as unknown as NewsArticle[];
      const score = scoreFeedEntryInterest(articles, interestProfile, {
        now,
        followedTopics,
      });
      scoreCache.set(entry, score);
      return score;
    };

    const partitioned = partitionAndSortFeedEntries(entries, readIds, {
      unreadComparator: (a, b) => {
        const diff = getScore(b) - getScore(a);
        if (Math.abs(diff) > 1e-6) return diff;
        return compareFeedEntriesByLatest(a, b);
      },
    });

    const diversifiedUnread = rankFeedEntriesByInterest(
      partitioned.unread,
      getScore,
      (entry) => getEntryArticles(entry)[0] as unknown as NewsArticle | undefined,
      compareFeedEntriesByLatest
    );

    return {
      unread: diversifiedUnread,
      read: partitioned.read,
    } as unknown as { unread: FeedEntry[]; read: FeedEntry[] };
  }, [clusteredNews, readIds, unreadSortMode, interestProfile, followedTopics]);

  // Paginate Unread and Read sections independently
  const itemsPerPage = settings.itemsPerPage ?? 20;
  const displayedUnread = useMemo(
    () => unreadNews.slice(0, unreadPage * itemsPerPage),
    [unreadNews, unreadPage, itemsPerPage]
  );
  const hasMoreUnread = displayedUnread.length < unreadNews.length;

  const displayedRead = useMemo(
    () => readNews.slice(0, readPage * itemsPerPage),
    [readNews, readPage, itemsPerPage]
  );
  const hasMoreRead = displayedRead.length < readNews.length;

  // Combined visible list in visual order for keyboard navigation & modal prev/next
  const displayedNews = useMemo(
    () => [...displayedUnread, ...displayedRead],
    [displayedUnread, displayedRead]
  );

  const loadMoreRef = useCallback((node: HTMLDivElement | null) => {
    if (loading || loadingMore) return;
    const canAutoLoadRead = hasMoreRead;
    const canAutoLoadUnread = !hasMoreRead && readNews.length === 0 && hasMoreUnread;
    if (!canAutoLoadRead && !canAutoLoadUnread) return;

    const observer = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) {
        setLoadingMore(true);
        setTimeout(() => {
          if (canAutoLoadRead) {
            setReadPage(prev => prev + 1);
          } else if (canAutoLoadUnread) {
            setUnreadPage(prev => prev + 1);
          }
          setLoadingMore(false);
        }, 300);
      }
    }, { threshold: 0.1, rootMargin: '200px' });

    if (node) observer.observe(node);

    return () => {
      if (node) observer.unobserve(node);
    };
  }, [loading, loadingMore, hasMoreRead, hasMoreUnread, readNews.length]);

  useEffect(() => {
    const handleScroll = () => {
      setShowScrollTop(window.scrollY > 400);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };


  const handleCardClick = useCallback((newsItem: NewsArticle) => {
    setSelectedNews(newsItem);

    const { readIds, settings, readingHistory: currentHistory } = stateRef.current;

    if (settings.trackReadArticles && !readIds.has(newsItem.id)) {
      recordArticleReadAsync(currentHistory, newsItem)
        .then((nextHistory) => {
          const persisted = nextHistory.records[newsItem.id];
          setReadingHistoryState(prev => ({
            ...prev,
            corrupted: false,
            history: persisted
              ? {
                  version: nextHistory.version,
                  records: {
                    ...(prev.history?.records || {}),
                    [newsItem.id]: persisted,
                  },
                }
              : prev.history,
          }));
          setStorageWriteError(null);
        })
        .catch((err) => {
          console.error('Failed to record article read in SQLite:', err);
          setStorageWriteError('পঠিত ইতিহাস সংরক্ষণ করা যায়নি।');
        });
    }

    setAllNews(prev =>
      prev.map(a => a.id === newsItem.id ? { ...a, isNew: false, isCached: true, isRead: true } : a)
    );
    markArticleOpened(newsItem.id).catch((err) => {
      console.error('Failed to update article read state in SQLite cache:', err);
    });
  }, []);

  const markArticlesAsRead = useCallback((articlesList: NewsArticle[]) => {
    const validArticles = articlesList.filter((article) => article && article.id);
    if (validArticles.length === 0) return;

    const { readIds: currentReadIds, readingHistory: currentHistory } = stateRef.current;
    const unreadArticles = validArticles.filter((article) => !currentReadIds.has(article.id));

    if (unreadArticles.length > 0) {
      const nowIso = new Date().toISOString();
      const dateKey = nowIso.split('T')[0];
      const optimisticRecords: Record<string, ReadingHistory['records'][string]> = {};
      for (const article of unreadArticles) {
        optimisticRecords[article.id] = {
          id: article.id,
          readAt: nowIso,
          dateKey,
          category: article.category || null,
          source: article.source || null,
          sourceId: article.sourceId || null,
        };
      }

      // Optimistically merge into React state + ref so rapid consecutive clicks never race or revert
      const optimisticIds = Object.keys(optimisticRecords);
      setReadingHistoryState((prev) => {
        const mergedHistory: ReadingHistory = {
          version: prev.history?.version || 1,
          records: {
            ...(prev.history?.records || {}),
            ...optimisticRecords,
          },
        };
        stateRef.current = {
          ...stateRef.current,
          readingHistory: mergedHistory,
          readIds: getReadIdsSet(mergedHistory),
        };
        return {
          ...prev,
          corrupted: false,
          history: mergedHistory,
        };
      });

      recordArticlesReadAsync(currentHistory, unreadArticles)
        .then((nextHistory) => {
          const persistedRecords: Record<string, ReadingHistory['records'][string]> = {};
          for (const id of optimisticIds) {
            if (nextHistory.records[id]) {
              persistedRecords[id] = nextHistory.records[id];
            }
          }
          setReadingHistoryState((prev) => ({
            ...prev,
            corrupted: false,
            history: {
              version: nextHistory.version,
              records: {
                ...(prev.history?.records || {}),
                ...persistedRecords,
              },
            },
          }));
          setStorageWriteError(null);
        })
        .catch((err) => {
          console.error('Failed to record articles read in SQLite:', err);
          // Roll back only the optimistically added IDs on persistence failure
          setReadingHistoryState((prev) => {
            const nextRecords = { ...(prev.history?.records || {}) };
            for (const id of optimisticIds) {
              delete nextRecords[id];
            }
            const rolledBackHistory: ReadingHistory = {
              version: prev.history?.version || 1,
              records: nextRecords,
            };
            stateRef.current = {
              ...stateRef.current,
              readingHistory: rolledBackHistory,
              readIds: getReadIdsSet(rolledBackHistory),
            };
            return {
              ...prev,
              history: rolledBackHistory,
            };
          });
          setStorageWriteError('পঠিত ইতিহাস সংরক্ষণ করা যায়নি।');
        });
    }

    const idSet = new Set(validArticles.map((article) => article.id));
    setAllNews((prev) =>
      prev.map((a) => (idSet.has(a.id) ? { ...a, isNew: false, isCached: true, isRead: true } : a))
    );
    markArticlesOpened(Array.from(idSet)).catch((err) => {
      console.error('Failed to update articles read state in SQLite cache:', err);
    });

    // Learn mild skip signal when user marks unread cards as read without opening them
    if (unreadArticles.length > 0) {
      const updatedProfile = applyQuickSkipToProfile(interestProfileRef.current, unreadArticles);
      interestProfileRef.current = updatedProfile;
      setInterestProfile(updatedProfile);
      saveInterestProfile(updatedProfile).catch((err) => {
        console.error('Failed to persist quick-skip interest update:', err);
      });
    }
  }, []);

  const handleMarkArticleRead = useCallback((article: NewsArticle) => {
    if (!article) return;
    markArticlesAsRead([article]);
  }, [markArticlesAsRead]);

  const handleMarkClusterRead = useCallback((cluster: NewsCluster) => {
    if (!cluster) return;
    markArticlesAsRead([cluster.primary, ...(cluster.related || [])]);
  }, [markArticlesAsRead]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Skip if typing in an input or using modifier keys
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key.toLowerCase();

      // / — open full-text search modal
      if (e.key === '/' && !e.shiftKey) {
        e.preventDefault();
        setShowSearch(true);
        return;
      }

      // ? — show shortcuts help
      if (key === '?' || (e.shiftKey && key === '/')) {
        e.preventDefault();
        setShowShortcuts(prev => !prev);
        return;
      }

      // Escape — close modals
      if (e.key === 'Escape') {
        if (showSearch) { setShowSearch(false); return; }
        if (showShortcuts) { setShowShortcuts(false); return; }
        if (selectedNews) { setSelectedNews(null); return; }
        setFocusedIndex(-1);
        return;
      }

      // If modal is open, arrow keys navigate articles
      if (selectedNews) {
        const idx = displayedNews.findIndex(n => n.id === selectedNews.id);
        if (e.key === 'ArrowLeft' && idx > 0) {
          e.preventDefault();
          const prev = displayedNews[idx - 1].primary;
          handleCardClick(prev);
        } else if (e.key === 'ArrowRight' && idx < displayedNews.length - 1) {
          e.preventDefault();
          const next = displayedNews[idx + 1].primary;
          handleCardClick(next);
        } else if (key === 'b') {
          toggleBookmark(selectedNews.id);
        }
        return;
      }

      // J — next card
      if (key === 'j') {
        e.preventDefault();
        setFocusedIndex(prev => {
          const next = Math.min(prev + 1, displayedNews.length - 1);
          // Scroll card into view
          setTimeout(() => {
            const cards = document.querySelectorAll('.news-card');
            cards[next]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 50);
          return next;
        });
      }

      // K — previous card
      if (key === 'k') {
        e.preventDefault();
        setFocusedIndex(prev => {
          const next = Math.max(prev - 1, 0);
          setTimeout(() => {
            const cards = document.querySelectorAll('.news-card');
            cards[next]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 50);
          return next;
        });
      }

      // O or Enter — open focused card (do not intercept Enter on native buttons/links)
      if ((key === 'o' || (key === 'enter' && tag !== 'BUTTON' && tag !== 'A')) && focusedIndex >= 0 && focusedIndex < displayedNews.length) {
        e.preventDefault();
        handleCardClick(displayedNews[focusedIndex].primary);
      }

      // B — bookmark focused card
      if (key === 'b' && focusedIndex >= 0 && focusedIndex < displayedNews.length) {
        toggleBookmark(displayedNews[focusedIndex].id);
      }

      // R — refresh
      if (key === 'r' && !loading) {
        e.preventDefault();
        loadNews();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedNews, displayedNews, focusedIndex, showShortcuts, showSearch, loading, handleCardClick, toggleBookmark, loadNews]); // Empty dependency array = stable function reference!

  const handleClearSearch = useCallback(() => {
    setRemoteSearching(false);
    setSearchQuery('');
    setFilteredNews(allNews);
    setUnreadPage(1);
    setReadPage(1);
  }, [allNews]);

  const handleSearchSubmit = async (query: string) => {
    if (!query || String(query).trim().length === 0) return;
    setRemoteSearching(true);
    try {
      const results = await searchAllSources(
        query,
        settings.sources as Parameters<typeof searchAllSources>[1]
      );
      setFilteredNews(results);
      setUnreadPage(1);
      setReadPage(1);
    } catch (e) {
      console.error('Remote search failed', e);
    } finally {
      setRemoteSearching(false);
    }
  };

  const handleGoHome = useCallback(() => {
    try {
      setRemoteSearching(false);
      setSearchQuery('');
      setSelectedCategory('All');
      setSelectedNews(null);
      loadNews(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      console.warn('handleGoHome error', e);
    }
  }, [loadNews]);

  if (storageError) {
    return (
      <div className="app">
        <main id="main-content" className="container main-content">
          <div className="error-state" role="alert">
            <h2>ডেটাবেস চালু করা যায়নি</h2>
            <p>{storageError}</p>
            <button
              type="button"
              onClick={() => setHydrationAttempt(n => n + 1)}
              className="retry-btn"
            >
              আবার চেষ্টা করুন
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (!storageReady) {
    return (
      <div className="app">
        <main id="main-content" className="container main-content">
          <div className="loading-state">
            <div className="loader"></div>
            <p>ডেটাবেস প্রস্তুত হচ্ছে...</p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="app">
      <SkipLink />
      <div id="a11y-announcer" aria-live="polite" aria-atomic="true" className="sr-only" />
      <Header
        onSearch={setSearchQuery}
        searchQuery={searchQuery}
        onSearchSubmit={handleSearchSubmit}
        remoteSearching={remoteSearching}
        onClearSearch={handleClearSearch}
        onSettingsClick={() => setShowSettings(true)}
        onStatsClick={() => setShowStats(true)}
        onHomeClick={handleGoHome}
        theme={settings.theme}
        onToggleTheme={handleToggleTheme}
      />



      <FilterBar
        selectedCategory={selectedCategory}
        onCategoryChange={setSelectedCategory}
        onManageTopics={() => setShowTopicManager(true)}
        calmModeEnabled={calmModeEnabled}
        onToggleCalmMode={handleToggleCalmMode}
        hiddenDistressingCount={hiddenDistressingCount}
      />

      <div className="daily-digest-trigger container">
        <button className="digest-btn" onClick={() => setShowDigest(true)}>
          <BookOpen size={18} />
          <span>আজকের বিশেষ সংস্করণ (Daily Digest)</span>
        </button>
      </div>

      <TrendingBar
        topics={trendingTopics}
        entities={trendingEntities}
        onTopicClick={(topic) => setSearchQuery(topic)}
      />

      <NewsTicker
        news={allNews}
        onNewsClick={handleCardClick}
      />

      <main id="main-content" className="container main-content">
        <div className="section-header">
          <div className="title-area">
            <LayoutGrid size={20} className="text-muted" />
            <h2>সর্বশেষ সংবাদ</h2>
            {lastUpdated && (
              <span className="status-chip last-updated">
                আপডেট: {lastUpdated.toLocaleTimeString('bn-BD')}
              </span>
            )}
          </div>
          <div className="header-actions">
            <span className="news-count">{filteredNews.length} টি খবর</span>

            <button
              className="view-mode-btn"
              onClick={toggleViewMode}
              title={viewMode === 'grid' ? "লিস্ট ভিউ" : "গ্রিড ভিউ"}
            >
              {viewMode === 'grid' ? (
                <div style={{ transform: 'rotate(90deg)' }}><LayoutGrid size={18} /></div>
              ) : (
                <LayoutGrid size={18} />
              )}
            </button>

            <button
              className={`auto-refresh-btn ${autoRefresh ? 'active' : ''}`}
              onClick={() => void handleSettingsChange({ autoRefresh: !autoRefresh })}
              title={autoRefresh ? 'অটো রিফ্রেশ বন্ধ করুন' : 'অটো রিফ্রেশ চালু করুন'}
            >
              {autoRefresh ? <Wifi size={18} /> : <WifiOff size={18} />}
              {autoRefresh ? 'লাইভ' : 'অফ'}
            </button>
            <button
              className={`refresh-btn ${loading || backgroundRefreshing || loadingImages ? 'is-loading' : ''}`}
              onClick={() => loadNews()}
              disabled={loading || backgroundRefreshing || loadingImages}
              style={{
                '--progress': `${(progress.current / (progress.total || 1)) * 100}%`
              } as React.CSSProperties}
            >
              <RefreshCw size={18} className={loading || backgroundRefreshing ? 'spin' : ''} />
              {loading || backgroundRefreshing ? (
                progress.total > 0 ? `${progress.current} / ${progress.total}` : 'চেক করা হচ্ছে...'
              ) : loadingImages ? (
                'ছবি লোড হচ্ছে...'
              ) : (
                'আপডেট করুন'
              )}
            </button>
          </div>
        </div>

        {storageWriteError && (
          <div className="partial-failure-banner" role="alert">
            <span>{storageWriteError}</span>
            <button
              type="button"
              className="partial-failure-dismiss"
              onClick={() => setStorageWriteError(null)}
              aria-label="বিজ্ঞপ্তি বন্ধ করুন"
            >
              ×
            </button>
          </div>
        )}

        {failedSources.length > 0 && !loading && !error && (
          <div className="partial-failure-banner" role="status">
            <span>
              কিছু উৎস লোড করা যায়নি ({failedSources.map(s => s.sourceName).join(', ')})। বাকি উৎসগুলোর সংবাদ দেখানো হচ্ছে।
            </span>
            <button
              type="button"
              className="partial-failure-dismiss"
              onClick={() => setFailedSources([])}
              aria-label="বিজ্ঞপ্তি বন্ধ করুন"
            >
              ×
            </button>
          </div>
        )}

        {loading ? (
          <div className="loading-state">
            <div className="loader"></div>
            <p>খবর লোড হচ্ছে...</p>
          </div>
        ) : error ? (
          <div className="error-state">
            <p>{error}</p>
            <button onClick={() => loadNews()} className="retry-btn">আবার চেষ্টা করুন</button>
          </div>
        ) : clusteredNews.length > 0 ? (
          <>
            <section className="feed-section unread-section" aria-labelledby="unread-section-heading">
              <div className="feed-section-header">
                <div className="feed-section-title">
                  <Newspaper size={18} className="feed-section-icon unread-icon" />
                  <h3 id="unread-section-heading">অপঠিত সংবাদ</h3>
                  <span className="section-count unread-count">{unreadNews.length} টি</span>
                </div>
                <div className="unread-sort-toggle" role="group" aria-label="অপঠিত সংবাদ সাজানোর ধরন">
                  <button
                    type="button"
                    className={`unread-sort-btn ${unreadSortMode === 'interest' ? 'active' : ''}`}
                    onClick={() => handleUnreadSortChange('interest')}
                    aria-pressed={unreadSortMode === 'interest'}
                    title="আপনার পাঠাভ্যাস ও আগ্রহের ভিত্তিতে সাজানো"
                  >
                    <Sparkles size={13} />
                    <span>আগ্রহ অনুযায়ী</span>
                  </button>
                  <button
                    type="button"
                    className={`unread-sort-btn ${unreadSortMode === 'latest' ? 'active' : ''}`}
                    onClick={() => handleUnreadSortChange('latest')}
                    aria-pressed={unreadSortMode === 'latest'}
                    title="সর্বশেষ প্রকাশিত সংবাদ আগে"
                  >
                    <Clock size={13} />
                    <span>সর্বশেষ আগে</span>
                  </button>
                </div>
              </div>

              {displayedUnread.length > 0 ? (
                <>
                  <VirtualizedFeedGrid
                    items={displayedUnread}
                    viewMode={viewMode}
                    viewDensity={settings.viewDensity || 'comfortable'}
                    getItemKey={(item) => `unread-${item.id}`}
                    renderItem={(item, index) => {
                      const itemTs = getValidTimestamp(item.primary);
                      const prevTs = index > 0 ? getValidTimestamp(displayedUnread[index - 1].primary) : null;
                      const isItemOlderThanVisit = itemTs !== null && itemTs < lastVisitTime;
                      const prevItemOlder = prevTs !== null && prevTs < lastVisitTime;
                      const showSeparator = unreadSortMode === 'latest' && index > 0 && isItemOlderThanVisit && !prevItemOlder;

                      return (
                        <>
                          {showSeparator && (
                            <div className="new-separator">
                              <span>আগের খবর</span>
                            </div>
                          )}

                          {item.isCluster ? (
                            <StoryCluster
                              cluster={item}
                              isRead={false}
                              readIds={readIds}
                              isBookmarked={bookmarks.has(item.primary.id)}
                              onToggleBookmark={(e) => {
                                e.stopPropagation();
                                toggleBookmark(item.primary.id);
                              }}
                              onArticleClick={handleCardClick}
                              onOpenPhotoCard={setShareCardNews}
                              onMarkAllRead={handleMarkClusterRead}
                              searchQuery={searchQuery}
                            />
                          ) : (
                            <div
                              onClick={() => { setFocusedIndex(index); handleCardClick(item.primary); }}
                              style={{ cursor: 'pointer' }}
                              className={focusedIndex === index ? 'keyboard-focus-wrapper' : ''}
                            >
                              <NewsCard
                                news={item.primary}
                                isRead={false}
                                isBookmarked={bookmarks.has(item.primary.id)}
                                isFocused={focusedIndex === index}
                                onToggleBookmark={(e) => {
                                  e.stopPropagation();
                                  toggleBookmark(item.primary.id);
                                }}
                                onMarkAsRead={() => handleMarkArticleRead(item.primary)}
                                onOpenPhotoCard={setShareCardNews}
                                searchQuery={searchQuery}
                              />
                            </div>
                          )}
                        </>
                      );
                    }}
                  />

                  {hasMoreUnread && (
                    <div className="section-load-more">
                      <button
                        type="button"
                        className="section-load-more-btn"
                        onClick={() => setUnreadPage(prev => prev + 1)}
                      >
                        আরো অপঠিত খবর দেখুন (বাকি {unreadNews.length - displayedUnread.length}টি)
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="section-empty">
                  <span>সব খবর পড়া হয়েছে — কোনো অপঠিত খবর নেই।</span>
                </div>
              )}
            </section>

            <section className="feed-section read-section" aria-labelledby="read-section-heading">
              <div className="feed-section-header">
                <div className="feed-section-title">
                  <CheckCircle2 size={18} className="feed-section-icon read-icon" />
                  <h3 id="read-section-heading">পঠিত সংবাদ</h3>
                  <span className="section-count read-count">{readNews.length} টি</span>
                </div>
                <span className="sort-indicator">
                  <Clock size={13} />
                  সর্বশেষ আগে
                </span>
              </div>

              {displayedRead.length > 0 ? (
                <>
                  <VirtualizedFeedGrid
                    items={displayedRead}
                    viewMode={viewMode}
                    viewDensity={settings.viewDensity || 'comfortable'}
                    getItemKey={(item) => `read-${item.id}`}
                    renderItem={(item, index) => {
                      const globalIndex = displayedUnread.length + index;

                      return item.isCluster ? (
                        <StoryCluster
                          cluster={item}
                          isRead={true}
                          readIds={readIds}
                          isBookmarked={bookmarks.has(item.primary.id)}
                          onToggleBookmark={(e) => {
                            e.stopPropagation();
                            toggleBookmark(item.primary.id);
                          }}
                          onArticleClick={handleCardClick}
                          onOpenPhotoCard={setShareCardNews}
                          onMarkAllRead={handleMarkClusterRead}
                          searchQuery={searchQuery}
                        />
                      ) : (
                        <div
                          onClick={() => { setFocusedIndex(globalIndex); handleCardClick(item.primary); }}
                          style={{ cursor: 'pointer' }}
                          className={focusedIndex === globalIndex ? 'keyboard-focus-wrapper' : ''}
                        >
                          <NewsCard
                            news={item.primary}
                            isRead={true}
                            isBookmarked={bookmarks.has(item.primary.id)}
                            isFocused={focusedIndex === globalIndex}
                            onToggleBookmark={(e) => {
                              e.stopPropagation();
                              toggleBookmark(item.primary.id);
                            }}
                            onMarkAsRead={() => handleMarkArticleRead(item.primary)}
                            onOpenPhotoCard={setShareCardNews}
                            searchQuery={searchQuery}
                          />
                        </div>
                      );
                    }}
                  />

                  {hasMoreRead && (
                    <div className="section-load-more">
                      <button
                        type="button"
                        className="section-load-more-btn"
                        onClick={() => setReadPage(prev => prev + 1)}
                      >
                        আরো পঠিত খবর দেখুন (বাকি {readNews.length - displayedRead.length}টি)
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="section-empty">
                  <span>এখনো কোনো খবর পড়া হয়নি। কোনো খবর পড়লে তা এখানে চলে আসবে।</span>
                </div>
              )}
            </section>

            <div ref={loadMoreRef} className="load-more-trigger">
              {loadingMore && (
                <div className="loading-more">
                  <Loader size={24} className="spin" />
                  <span>আরো খবর লোড হচ্ছে...</span>
                </div>
              )}
              {!hasMoreUnread && !hasMoreRead && displayedNews.length > 0 && (
                <div className="end-of-feed">
                  <span>সব খবর দেখা হয়েছে</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="no-results">
            {selectedCategory === 'Following' && followedTopics.length === 0 ? (
              <div style={{ textAlign: 'center' }}>
                <p>আপনি এখনো কোনো টপিক ফলো করেননি।</p>
                <button className="btn-primary" onClick={() => setShowTopicManager(true)} style={{ marginTop: '10px' }}>
                  টপিক যোগ করুন
                </button>
              </div>
            ) : (
              <p>আপনার খোঁজা অনুযায়ী কোনো খবর পাওয়া যায়নি।</p>
            )}
          </div>
        )}
      </main>

      <footer className="app-footer">
        <div className="container">
          <p>© {new Date().getFullYear()} বাংলার খবর - সকল প্রধান পোর্টাল থেকে সংবাদ</p>
        </div>
      </footer>

      {selectedNews && (
        <LazyFeatureBoundary onClose={() => setSelectedNews(null)} loadingLabel="সংবাদ লোড হচ্ছে...">
          <NewsModal
            news={selectedNews}
            onClose={() => setSelectedNews(null)}
            isBookmarked={bookmarks.has(selectedNews.id)}
            onToggleBookmark={() => toggleBookmark(selectedNews.id)}
            allNews={allNews}
            onArticleClick={handleCardClick}
            onPrev={() => {
              const idx = displayedNews.findIndex(n => n.id === selectedNews.id);
              if (idx > 0) handleCardClick(displayedNews[idx - 1].primary);
            }}
            onNext={() => {
              const idx = displayedNews.findIndex(n => n.id === selectedNews.id);
              if (idx < displayedNews.length - 1) handleCardClick(displayedNews[idx + 1].primary);
            }}
            hasPrev={displayedNews.findIndex(n => n.id === selectedNews.id) > 0}
            hasNext={displayedNews.findIndex(n => n.id === selectedNews.id) < displayedNews.length - 1}
            onEngagementSession={handleEngagementSession}
          />
        </LazyFeatureBoundary>
      )}

      {shareCardNews && (
        <LazyFeatureBoundary onClose={() => setShareCardNews(null)} loadingLabel="ফটো কার্ড লোড হচ্ছে...">
          <ShareCard news={shareCardNews} onClose={() => setShareCardNews(null)} />
        </LazyFeatureBoundary>
      )}

      {showSettings && (
        <LazyFeatureBoundary onClose={() => setShowSettings(false)} loadingLabel="সেটিংস লোড হচ্ছে...">
          <Settings
            isOpen={showSettings}
            onClose={() => setShowSettings(false)}
            currentSettings={settings}
            onSettingsChange={handleSettingsChange}
            onClearHistory={handleClearHistory}
            sourceStatuses={sourceStatuses}
            onSourcesAdded={handleSourcesAdded}
          />
        </LazyFeatureBoundary>
      )}

      {showStats && (
        <LazyFeatureBoundary onClose={() => setShowStats(false)} loadingLabel="পরিসংখ্যান লোড হচ্ছে...">
          <StatsModal
            isOpen={showStats}
            onClose={() => setShowStats(false)}
            readingHistory={readingHistory}
            allNews={allNews}
            historyCorrupted={historyCorrupted}
            onRecoverHistory={handleClearHistory}
          />
        </LazyFeatureBoundary>
      )}

      {showTopicManager && (
        <LazyFeatureBoundary onClose={() => setShowTopicManager(false)} loadingLabel="টপিক ম্যানেজার লোড হচ্ছে...">
          <TopicManager
            isOpen={showTopicManager}
            onClose={() => setShowTopicManager(false)}
            topics={followedTopics}
            onAddTopic={handleAddTopic}
            onRemoveTopic={handleRemoveTopic}
          />
        </LazyFeatureBoundary>
      )}

      {showScrollTop && (
        <button
          className="scroll-top-btn"
          onClick={scrollToTop}
          title="উপরে যান"
        >
          <ChevronUp size={24} />
        </button>
      )}

      {showShortcuts && (
        <LazyFeatureBoundary onClose={() => setShowShortcuts(false)} loadingLabel="শর্টকাট লোড হচ্ছে...">
          <KeyboardShortcuts onClose={() => setShowShortcuts(false)} />
        </LazyFeatureBoundary>
      )}

      {showDigest && (
        <LazyFeatureBoundary onClose={() => setShowDigest(false)} loadingLabel="ডেইলি ডাইজেস্ট লোড হচ্ছে...">
          <DailyDigest
            isOpen={showDigest}
            onClose={() => setShowDigest(false)}
            onSelectArticle={handleCardClick}
            news={allNews}
            categories={DIGEST_CATEGORY_IDS}
          />
        </LazyFeatureBoundary>
      )}

      {showSearch && (
        <LazyFeatureBoundary onClose={() => setShowSearch(false)} loadingLabel="অনুসন্ধান লোড হচ্ছে...">
          <SearchModal
            isOpen={showSearch}
            onClose={() => setShowSearch(false)}
            onSelectArticle={handleCardClick}
            selectedCategory={selectedCategory}
            enabledSources={settings.enabledSources}
          />
        </LazyFeatureBoundary>
      )}

      <UpdateBanner />
    </div>
  );
}

export default App;
