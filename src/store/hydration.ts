import { useStore } from './index';
import {
  getSettings,
  getPreference,
  setPreference,
  PREFERENCE_KEYS,
} from '../services/database/repositories/preferencesRepository';
import { getFollowedTopics } from '../services/database/repositories/followedTopicsRepository';
import { getBookmarks } from '../services/database/repositories/bookmarksRepository';
import { loadReadingHistoryAsync } from '../services/readingHistory';
import { getFreshCachedArticles } from '../services/database/repositories/articlesRepository';
import { getOfflineArticles } from '../services/offlineStorage';
import { normalizeCategoryId } from '../utils/categories';
import { applyDocumentTheme } from '../utils/themeUtils';
import { normalizeNewsRetentionDays } from '../utils/dateUtils';
import type { AppSettings, NewsArticle } from '../types';

export const hydrateStore = async (): Promise<void> => {
  const {
    setStorageReady,
    setStorageError,
    updateSettings,
    setFollowedTopics,
    setBookmarks,
    setViewMode,
    setFontSize,
    setAutoRefresh,
    setReadingHistory,
    setHistoryCorrupted,
    setLastVisitTime,
    setOfflineNews,
    setLastUpdated,
    setAllNews,
    setSelectedCategory,
    partitionNews,
  } = useStore.getState();

  try {
    const settings = await getSettings({} as AppSettings);
    const retentionDays = normalizeNewsRetentionDays(settings?.newsRetentionDays);

    const [
      followedTopics,
      bookmarks,
      viewMode,
      fontSize,
      lastVisit,
      historyResult,
      freshCache,
      offlineNews,
    ] = await Promise.all([
      getFollowedTopics(),
      getBookmarks(),
      getPreference(PREFERENCE_KEYS.VIEW_MODE, 'grid'),
      getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE, 16),
      getPreference(PREFERENCE_KEYS.LAST_VISIT_TIME, Date.now()),
      loadReadingHistoryAsync(),
      getFreshCachedArticles({ maxAgeMs: retentionDays * 24 * 60 * 60 * 1000 }),
      getOfflineArticles(),
    ]);

    if (settings) {
      updateSettings(settings);
      setAutoRefresh(settings.autoRefresh ?? true);
      applyDocumentTheme(settings.theme);
      if (settings.fontFamily && typeof document !== 'undefined') {
        document.body.style.fontFamily = settings.fontFamily;
      }
      setSelectedCategory(normalizeCategoryId(settings.defaultCategory));
    }

    setFollowedTopics(followedTopics);
    setBookmarks(new Set(bookmarks));
    setViewMode(viewMode === 'list' ? 'list' : 'grid');
    setFontSize(typeof fontSize === 'number' ? fontSize : 16);
    setReadingHistory(historyResult.history);
    setHistoryCorrupted(historyResult.corrupted);
    setLastVisitTime(Number.isFinite(Number(lastVisit)) ? Number(lastVisit) : Date.now());
    setOfflineNews(offlineNews as NewsArticle[]);

    if (freshCache.length > 0) {
      setAllNews(freshCache);
      setLastUpdated(new Date());
      partitionNews();
    }

    setStorageReady(true);
    await setPreference(PREFERENCE_KEYS.LAST_VISIT_TIME, Date.now());
  } catch (error) {
    setStorageError(error instanceof Error ? error.message : 'Database initialization failed');
  }
};
