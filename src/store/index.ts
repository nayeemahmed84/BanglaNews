import { create } from 'zustand';
import { devtools, persist, subscribeWithSelector } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';
import type { NewsArticle, NewsSource, AppSettings, ReadingHistory } from '../types';
import { partitionAndSortFeedEntries, type FeedEntry } from '../utils/feedSections';
import { compareByPubDateDesc } from '../utils/dateUtils';

export interface StoreFailedSource {
  sourceId: string;
  sourceName: string;
  error: string;
}

export interface StoreSourceStatus {
  sourceId: string;
  sourceName: string;
  ok: boolean;
  count: number;
  fetchMode?: string | null;
  error?: string | null;
}

export interface NewsState {
  allNews: NewsArticle[];
  filteredNews: NewsArticle[];
  clusteredNews: FeedEntry<NewsArticle>[];
  unreadNews: FeedEntry<NewsArticle>[];
  readNews: FeedEntry<NewsArticle>[];
  displayedUnread: FeedEntry<NewsArticle>[];
  displayedRead: FeedEntry<NewsArticle>[];
  loading: boolean;
  loadingMore: boolean;
  backgroundRefreshing: boolean;
  loadingImages: boolean;
  error: string | null;
  failedSources: StoreFailedSource[];
  sourceStatuses: StoreSourceStatus[];
  lastUpdated: Date | null;
  progress: { current: number; total: number };
  searchQuery: string;
  selectedCategory: string;
  remoteSearching: boolean;
  unreadPage: number;
  readPage: number;
  hasMoreUnread: boolean;
  hasMoreRead: boolean;
}

export interface UIState {
  viewMode: 'grid' | 'list';
  showSettings: boolean;
  showStats: boolean;
  showTopicManager: boolean;
  showDigest: boolean;
  showShortcuts: boolean;
  selectedNews: NewsArticle | null;
  focusedIndex: number;
  showScrollTop: boolean;
  storageReady: boolean;
  storageError: string | null;
  storageWriteError: string | null;
  lastVisitTime: number;
  offlineNews: NewsArticle[];
  followedTopics: string[];
  bookmarks: Set<string>;
  readingHistory: ReadingHistory;
  historyCorrupted: boolean;
}

export interface SettingsState {
  sources: NewsSource[];
  enabledSources: string[];
  theme: 'light' | 'dark' | 'sepia' | 'system' | string;
  fontSize: number;
  viewDensity: 'compact' | 'comfortable' | 'spacious' | string;
  autoRefresh: boolean;
  refreshInterval: number;
  enableClustering: boolean;
  showSourceReliability: boolean;
  itemsPerPage: number;
  defaultCategory: string;
  trackReadArticles: boolean;
  fontFamily: string;
  cacheEnabled: boolean;
  imagePreloading: boolean;
}

export type StoreState = NewsState & UIState & SettingsState;

export interface StoreActions {
  // News actions
  setAllNews: (news: NewsArticle[]) => void;
  mergeNews: (fetched: NewsArticle[], isAutoRefresh?: boolean) => void;
  setFilteredNews: (news: NewsArticle[]) => void;
  setClusteredNews: (news: FeedEntry<NewsArticle>[]) => void;
  partitionNews: () => void;
  setLoading: (loading: boolean) => void;
  setLoadingMore: (loading: boolean) => void;
  setBackgroundRefreshing: (refreshing: boolean) => void;
  setLoadingImages: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setFailedSources: (sources: StoreFailedSource[]) => void;
  setSourceStatuses: (statuses: StoreSourceStatus[]) => void;
  setLastUpdated: (date: Date | null) => void;
  setProgress: (progress: { current: number; total: number }) => void;
  setSearchQuery: (query: string) => void;
  setSelectedCategory: (category: string) => void;
  setRemoteSearching: (searching: boolean) => void;
  setUnreadPage: (page: number) => void;
  setReadPage: (page: number) => void;
  incrementUnreadPage: () => void;
  incrementReadPage: () => void;
  setHasMoreUnread: (hasMore: boolean) => void;
  setHasMoreRead: (hasMore: boolean) => void;
  loadMore: () => void;

  // UI actions
  setViewMode: (mode: 'grid' | 'list') => void;
  toggleViewMode: () => void;
  setShowSettings: (show: boolean) => void;
  setShowStats: (show: boolean) => void;
  setShowTopicManager: (show: boolean) => void;
  setShowDigest: (show: boolean) => void;
  setShowShortcuts: (show: boolean) => void;
  setSelectedNews: (news: NewsArticle | null) => void;
  setFocusedIndex: (index: number) => void;
  setShowScrollTop: (show: boolean) => void;
  setStorageReady: (ready: boolean) => void;
  setStorageError: (error: string | null) => void;
  setStorageWriteError: (error: string | null) => void;
  setLastVisitTime: (time: number) => void;
  setOfflineNews: (news: NewsArticle[]) => void;
  setFontSize: (size: number) => void;
  setAutoRefresh: (enabled: boolean) => void;
  setFollowedTopics: (topics: string[]) => void;
  setBookmarks: (bookmarks: Set<string>) => void;
  toggleBookmark: (articleId: string) => void;
  setReadingHistory: (history: ReadingHistory) => void;
  setHistoryCorrupted: (corrupted: boolean) => void;

  // Settings actions
  updateSettings: (settings: Partial<AppSettings>) => void;
  toggleSource: (sourceId: string) => void;
  selectAllSources: () => void;
  deselectAllSources: () => void;
  addSource: (source: NewsSource) => void;
  updateSource: (sourceId: string, updates: Partial<NewsSource>) => void;
  deleteSource: (sourceId: string) => void;

  // Computed/derived
  getDisplayedNews: () => FeedEntry<NewsArticle>[];
  getReadIds: () => Set<string>;

  // Reset
  resetNewsState: () => void;
  resetUIState: () => void;
  resetAll: () => void;
}

const initialNewsState: NewsState = {
  allNews: [],
  filteredNews: [],
  clusteredNews: [],
  unreadNews: [],
  readNews: [],
  displayedUnread: [],
  displayedRead: [],
  loading: true,
  loadingMore: false,
  backgroundRefreshing: false,
  loadingImages: false,
  error: null,
  failedSources: [],
  sourceStatuses: [],
  lastUpdated: null,
  progress: { current: 0, total: 0 },
  searchQuery: '',
  selectedCategory: 'All',
  remoteSearching: false,
  unreadPage: 1,
  readPage: 1,
  hasMoreUnread: false,
  hasMoreRead: false,
};

const initialUIState: UIState = {
  viewMode: 'grid',
  showSettings: false,
  showStats: false,
  showTopicManager: false,
  showDigest: false,
  showShortcuts: false,
  selectedNews: null,
  focusedIndex: -1,
  showScrollTop: false,
  storageReady: false,
  storageError: null,
  storageWriteError: null,
  lastVisitTime: Date.now(),
  offlineNews: [],
  followedTopics: [],
  bookmarks: new Set<string>(),
  readingHistory: { version: 1, records: {} },
  historyCorrupted: false,
};

const initialSettingsState: SettingsState = {
  sources: [],
  enabledSources: [],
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
  fontFamily: 'Inter',
  cacheEnabled: true,
  imagePreloading: true,
};

export const useStore = create<StoreState & StoreActions>()(
  devtools(
    subscribeWithSelector(
      persist(
        (set, get) => ({
          ...initialNewsState,
          ...initialUIState,
          ...initialSettingsState,

          // News actions
          setAllNews: (news) => set({ allNews: news }, false, 'setAllNews'),

          mergeNews: (fetched, isAutoRefresh = false) => {
            const { allNews } = get();
            const map = new Map<string, NewsArticle>();
            for (const item of allNews) {
              map.set(item.id, item);
            }
            for (const item of fetched) {
              const existing = map.get(item.id);
              if (existing) {
                map.set(item.id, {
                  ...existing,
                  ...item,
                  image: item.image || existing.image,
                  isNew: isAutoRefresh ? false : existing.isNew,
                });
              } else {
                map.set(item.id, { ...item, isNew: isAutoRefresh });
              }
            }
            const merged = Array.from(map.values()).sort(compareByPubDateDesc);
            set({ allNews: merged }, false, 'mergeNews');
          },

          setFilteredNews: (news) => set({ filteredNews: news }, false, 'setFilteredNews'),
          setClusteredNews: (news) => set({ clusteredNews: news }, false, 'setClusteredNews'),

          partitionNews: () => {
            const { clusteredNews, readingHistory, itemsPerPage, unreadPage, readPage } = get();
            const readIds = new Set(Object.keys(readingHistory.records || {}));
            const { unread: unreadEntries, read: readEntries } = partitionAndSortFeedEntries(
              clusteredNews,
              readIds
            );
            const displayedUnread = unreadEntries.slice(0, unreadPage * itemsPerPage);
            const displayedRead = readEntries.slice(0, readPage * itemsPerPage);
            set(
              {
                unreadNews: unreadEntries,
                readNews: readEntries,
                displayedUnread,
                displayedRead,
                hasMoreUnread: displayedUnread.length < unreadEntries.length,
                hasMoreRead: displayedRead.length < readEntries.length,
              },
              false,
              'partitionNews'
            );
          },

          setLoading: (loading) => set({ loading }, false, 'setLoading'),
          setLoadingMore: (loadingMore) => set({ loadingMore }, false, 'setLoadingMore'),
          setBackgroundRefreshing: (backgroundRefreshing) =>
            set({ backgroundRefreshing }, false, 'setBackgroundRefreshing'),
          setLoadingImages: (loadingImages) => set({ loadingImages }, false, 'setLoadingImages'),
          setError: (error) => set({ error }, false, 'setError'),
          setFailedSources: (failedSources) => set({ failedSources }, false, 'setFailedSources'),
          setSourceStatuses: (sourceStatuses) => set({ sourceStatuses }, false, 'setSourceStatuses'),
          setLastUpdated: (lastUpdated) => set({ lastUpdated }, false, 'setLastUpdated'),
          setProgress: (progress) => set({ progress }, false, 'setProgress'),
          setSearchQuery: (searchQuery) =>
            set({ searchQuery, unreadPage: 1, readPage: 1 }, false, 'setSearchQuery'),
          setSelectedCategory: (selectedCategory) =>
            set({ selectedCategory, unreadPage: 1, readPage: 1 }, false, 'setSelectedCategory'),
          setRemoteSearching: (remoteSearching) =>
            set({ remoteSearching }, false, 'setRemoteSearching'),
          setUnreadPage: (unreadPage) => set({ unreadPage }, false, 'setUnreadPage'),
          setReadPage: (readPage) => set({ readPage }, false, 'setReadPage'),
          incrementUnreadPage: () =>
            set((s) => ({ unreadPage: s.unreadPage + 1 }), false, 'incrementUnreadPage'),
          incrementReadPage: () =>
            set((s) => ({ readPage: s.readPage + 1 }), false, 'incrementReadPage'),
          setHasMoreUnread: (hasMoreUnread) => set({ hasMoreUnread }, false, 'setHasMoreUnread'),
          setHasMoreRead: (hasMoreRead) => set({ hasMoreRead }, false, 'setHasMoreRead'),

          loadMore: () => {
            const { hasMoreRead, hasMoreUnread, readNews } = get();
            if (hasMoreRead) {
              get().incrementReadPage();
            } else if (hasMoreUnread && readNews.length === 0) {
              get().incrementUnreadPage();
            }
          },

          // UI actions
          setViewMode: (viewMode) => set({ viewMode }, false, 'setViewMode'),
          toggleViewMode: () =>
            set((s) => ({ viewMode: s.viewMode === 'grid' ? 'list' : 'grid' }), false, 'toggleViewMode'),
          setShowSettings: (showSettings) => set({ showSettings }, false, 'setShowSettings'),
          setShowStats: (showStats) => set({ showStats }, false, 'setShowStats'),
          setShowTopicManager: (showTopicManager) =>
            set({ showTopicManager }, false, 'setShowTopicManager'),
          setShowDigest: (showDigest) => set({ showDigest }, false, 'setShowDigest'),
          setShowShortcuts: (showShortcuts) => set({ showShortcuts }, false, 'setShowShortcuts'),
          setSelectedNews: (selectedNews) =>
            set({ selectedNews, focusedIndex: -1 }, false, 'setSelectedNews'),
          setFocusedIndex: (focusedIndex) => set({ focusedIndex }, false, 'setFocusedIndex'),
          setShowScrollTop: (showScrollTop) => set({ showScrollTop }, false, 'setShowScrollTop'),
          setStorageReady: (storageReady) => set({ storageReady }, false, 'setStorageReady'),
          setStorageError: (storageError) => set({ storageError }, false, 'setStorageError'),
          setStorageWriteError: (storageWriteError) =>
            set({ storageWriteError }, false, 'setStorageWriteError'),
          setLastVisitTime: (lastVisitTime) => set({ lastVisitTime }, false, 'setLastVisitTime'),
          setOfflineNews: (offlineNews) => set({ offlineNews }, false, 'setOfflineNews'),
          setFontSize: (fontSize) => set({ fontSize }, false, 'setFontSize'),
          setAutoRefresh: (autoRefresh) => set({ autoRefresh }, false, 'setAutoRefresh'),
          setFollowedTopics: (followedTopics) =>
            set({ followedTopics }, false, 'setFollowedTopics'),
          setBookmarks: (bookmarks) => set({ bookmarks }, false, 'setBookmarks'),
          toggleBookmark: (articleId) =>
            set(
              (s) => {
                const next = new Set(s.bookmarks);
                if (next.has(articleId)) next.delete(articleId);
                else next.add(articleId);
                return { bookmarks: next };
              },
              false,
              'toggleBookmark'
            ),
          setReadingHistory: (readingHistory) =>
            set({ readingHistory }, false, 'setReadingHistory'),
          setHistoryCorrupted: (historyCorrupted) =>
            set({ historyCorrupted }, false, 'setHistoryCorrupted'),

          // Settings actions
          updateSettings: (settings) =>
            set((s) => ({ ...s, ...settings }), false, 'updateSettings'),
          toggleSource: (sourceId) =>
            set(
              (s) => ({
                enabledSources: s.enabledSources.includes(sourceId)
                  ? s.enabledSources.filter((id) => id !== sourceId)
                  : [...s.enabledSources, sourceId],
              }),
              false,
              'toggleSource'
            ),
          selectAllSources: () =>
            set((s) => ({ enabledSources: s.sources.map((src) => src.id) }), false, 'selectAllSources'),
          deselectAllSources: () => set({ enabledSources: [] }, false, 'deselectAllSources'),
          addSource: (source) =>
            set(
              (s) => ({
                sources: [...s.sources, source],
                enabledSources: Array.from(new Set([...s.enabledSources, source.id])),
              }),
              false,
              'addSource'
            ),
          updateSource: (sourceId, updates) =>
            set(
              (s) => ({
                sources: s.sources.map((src) =>
                  src.id === sourceId ? { ...src, ...updates } : src
                ),
              }),
              false,
              'updateSource'
            ),
          deleteSource: (sourceId) =>
            set(
              (s) => ({
                sources: s.sources.filter((src) => src.id !== sourceId),
                enabledSources: s.enabledSources.filter((id) => id !== sourceId),
              }),
              false,
              'deleteSource'
            ),

          // Computed
          getDisplayedNews: () => {
            const { displayedUnread, displayedRead } = get();
            return [...displayedUnread, ...displayedRead];
          },

          getReadIds: () => {
            const { readingHistory } = get();
            return new Set(Object.keys(readingHistory.records || {}));
          },

          // Reset
          resetNewsState: () => set(initialNewsState, false, 'resetNewsState'),
          resetUIState: () =>
            set({ ...initialUIState, bookmarks: new Set<string>() }, false, 'resetUIState'),
          resetAll: () =>
            set(
              {
                ...initialNewsState,
                ...initialUIState,
                bookmarks: new Set<string>(),
                ...initialSettingsState,
              },
              false,
              'resetAll'
            ),
        }),
        {
          name: 'banglanews-store',
          partialize: (state) => ({
            sources: state.sources,
            enabledSources: state.enabledSources,
            theme: state.theme,
            fontSize: state.fontSize,
            viewDensity: state.viewDensity,
            autoRefresh: state.autoRefresh,
            showSourceReliability: state.showSourceReliability,
            enableClustering: state.enableClustering,
            refreshInterval: state.refreshInterval,
            itemsPerPage: state.itemsPerPage,
            defaultCategory: state.defaultCategory,
            trackReadArticles: state.trackReadArticles,
            fontFamily: state.fontFamily,
            cacheEnabled: state.cacheEnabled,
            imagePreloading: state.imagePreloading,
            viewMode: state.viewMode,
            followedTopics: state.followedTopics,
            lastVisitTime: state.lastVisitTime,
          }),
        }
      )
    ),
    { name: 'BanglaNewsStore' }
  )
);

export const useNews = () =>
  useStore(
    useShallow((s) => ({
      allNews: s.allNews,
      filteredNews: s.filteredNews,
      clusteredNews: s.clusteredNews,
      unreadNews: s.unreadNews,
      readNews: s.readNews,
      displayedUnread: s.displayedUnread,
      displayedRead: s.displayedRead,
      loading: s.loading,
      loadingMore: s.loadingMore,
      backgroundRefreshing: s.backgroundRefreshing,
      loadingImages: s.loadingImages,
      error: s.error,
      failedSources: s.failedSources,
      sourceStatuses: s.sourceStatuses,
      lastUpdated: s.lastUpdated,
      progress: s.progress,
      searchQuery: s.searchQuery,
      selectedCategory: s.selectedCategory,
      remoteSearching: s.remoteSearching,
      unreadPage: s.unreadPage,
      readPage: s.readPage,
      hasMoreUnread: s.hasMoreUnread,
      hasMoreRead: s.hasMoreRead,
    }))
  );

export const useUI = () =>
  useStore(
    useShallow((s) => ({
      viewMode: s.viewMode,
      showSettings: s.showSettings,
      showStats: s.showStats,
      showTopicManager: s.showTopicManager,
      showDigest: s.showDigest,
      showShortcuts: s.showShortcuts,
      selectedNews: s.selectedNews,
      focusedIndex: s.focusedIndex,
      showScrollTop: s.showScrollTop,
      storageReady: s.storageReady,
      storageError: s.storageError,
      storageWriteError: s.storageWriteError,
      lastVisitTime: s.lastVisitTime,
      offlineNews: s.offlineNews,
      fontSize: s.fontSize,
      autoRefresh: s.autoRefresh,
      followedTopics: s.followedTopics,
      bookmarks: s.bookmarks,
      readingHistory: s.readingHistory,
      historyCorrupted: s.historyCorrupted,
    }))
  );

export const useSettings = () =>
  useStore(
    useShallow((s) => ({
      sources: s.sources,
      enabledSources: s.enabledSources,
      theme: s.theme,
      fontSize: s.fontSize,
      viewDensity: s.viewDensity,
      autoRefresh: s.autoRefresh,
      showSourceReliability: s.showSourceReliability,
      enableClustering: s.enableClustering,
      refreshInterval: s.refreshInterval,
      itemsPerPage: s.itemsPerPage,
      defaultCategory: s.defaultCategory,
      trackReadArticles: s.trackReadArticles,
      fontFamily: s.fontFamily,
      cacheEnabled: s.cacheEnabled,
      imagePreloading: s.imagePreloading,
    }))
  );

export const useActions = () =>
  useStore(
    useShallow((s) => ({
      setAllNews: s.setAllNews,
      mergeNews: s.mergeNews,
      setFilteredNews: s.setFilteredNews,
      setClusteredNews: s.setClusteredNews,
      partitionNews: s.partitionNews,
      setLoading: s.setLoading,
      setLoadingMore: s.setLoadingMore,
      setBackgroundRefreshing: s.setBackgroundRefreshing,
      setLoadingImages: s.setLoadingImages,
      setError: s.setError,
      setFailedSources: s.setFailedSources,
      setSourceStatuses: s.setSourceStatuses,
      setLastUpdated: s.setLastUpdated,
      setProgress: s.setProgress,
      setSearchQuery: s.setSearchQuery,
      setSelectedCategory: s.setSelectedCategory,
      setRemoteSearching: s.setRemoteSearching,
      setUnreadPage: s.setUnreadPage,
      setReadPage: s.setReadPage,
      incrementUnreadPage: s.incrementUnreadPage,
      incrementReadPage: s.incrementReadPage,
      setHasMoreUnread: s.setHasMoreUnread,
      setHasMoreRead: s.setHasMoreRead,
      loadMore: s.loadMore,
      setViewMode: s.setViewMode,
      toggleViewMode: s.toggleViewMode,
      setShowSettings: s.setShowSettings,
      setShowStats: s.setShowStats,
      setShowTopicManager: s.setShowTopicManager,
      setShowDigest: s.setShowDigest,
      setShowShortcuts: s.setShowShortcuts,
      setSelectedNews: s.setSelectedNews,
      setFocusedIndex: s.setFocusedIndex,
      setShowScrollTop: s.setShowScrollTop,
      setStorageReady: s.setStorageReady,
      setStorageError: s.setStorageError,
      setStorageWriteError: s.setStorageWriteError,
      setLastVisitTime: s.setLastVisitTime,
      setOfflineNews: s.setOfflineNews,
      setFontSize: s.setFontSize,
      setAutoRefresh: s.setAutoRefresh,
      setFollowedTopics: s.setFollowedTopics,
      setBookmarks: s.setBookmarks,
      toggleBookmark: s.toggleBookmark,
      setReadingHistory: s.setReadingHistory,
      setHistoryCorrupted: s.setHistoryCorrupted,
      updateSettings: s.updateSettings,
      toggleSource: s.toggleSource,
      selectAllSources: s.selectAllSources,
      deselectAllSources: s.deselectAllSources,
      addSource: s.addSource,
      updateSource: s.updateSource,
      deleteSource: s.deleteSource,
      getDisplayedNews: s.getDisplayedNews,
      getReadIds: s.getReadIds,
      resetNewsState: s.resetNewsState,
      resetUIState: s.resetUIState,
      resetAll: s.resetAll,
    }))
  );
