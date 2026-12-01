/**
 * Offline Storage Service backed by the shared SQLite `offline_articles` table.
 * Preserves savedAt timestamps, newest-first listing, stable IDs, and atomic replacement.
 */
import {
    saveOfflineArticleInDb,
    getOfflineArticlesFromDb,
    removeOfflineArticleFromDb,
    isOfflineArticleSavedInDb,
    replaceOfflineArticlesInDb,
} from './database/repositories/offlineArticlesRepository.js';
import type { NewsArticle } from '../types';

export type OfflineArticle = Partial<NewsArticle> & {
    id: string;
    savedAt?: number;
};

export const saveForOffline = async (article: OfflineArticle): Promise<unknown> => {
    return saveOfflineArticleInDb(article, { savedAt: Date.now() });
};

export const getOfflineArticles = async (): Promise<OfflineArticle[]> => {
    return getOfflineArticlesFromDb() as Promise<OfflineArticle[]>;
};

export const removeOfflineArticle = async (id: string): Promise<unknown> => {
    return removeOfflineArticleFromDb(id);
};

export const isArticleSaved = async (id: string): Promise<boolean> => {
    return isOfflineArticleSavedInDb(id);
};

export const replaceOfflineArticles = async (articles: OfflineArticle[] = []): Promise<unknown> => {
    return replaceOfflineArticlesInDb(articles);
};


export const precacheArticlesForOffline = async (articleUrls: string[]): Promise<void> => {
  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    navigator.serviceWorker.controller
  ) {
    navigator.serviceWorker.controller.postMessage({
      type: 'CACHE_ARTICLES',
      urls: articleUrls,
    });
  }
};

export const getCachedArticleUrls = async (): Promise<string[]> => {
  if (typeof caches === 'undefined') return [];
  const cache = await caches.open('offline-articles');
  const keys = await cache.keys();
  return keys.map((req) => req.url);
};
