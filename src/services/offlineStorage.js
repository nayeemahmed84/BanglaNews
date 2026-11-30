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

export const saveForOffline = async (article) => {
    return saveOfflineArticleInDb(article, { savedAt: Date.now() });
};

export const getOfflineArticles = async () => {
    return getOfflineArticlesFromDb();
};

export const removeOfflineArticle = async (id) => {
    return removeOfflineArticleFromDb(id);
};

export const isArticleSaved = async (id) => {
    return isOfflineArticleSavedInDb(id);
};

export const replaceOfflineArticles = async (articles = []) => {
    return replaceOfflineArticlesInDb(articles);
};
