import { compareByPubDateDesc } from './dateUtils';
import type { NewsArticle } from '../types';

/**
 * Deterministically scores and ranks related articles from `allNews` for `currentNews`.
 * Excludes the current article and omits zero-relevance candidates.
 */
export const computeRelatedArticles = <T extends Partial<NewsArticle>>(
    currentNews: T | null | undefined,
    allNews: T[] | null | undefined,
    limit: number = 4
): T[] => {
    if (!currentNews || !Array.isArray(allNews) || allNews.length === 0) {
        return [];
    }

    const keywords = Array.from(
        new Set(
            (currentNews.title || '')
                .toLowerCase()
                .split(/\s+/)
                .map((w) => w.replace(/[.,/#!$%^&*;:{}=\-_`~()"'।?]/g, '').trim())
                .filter((w) => w.length > 3)
        )
    );

    const scored: { item: T; score: number }[] = [];
    for (const item of allNews) {
        if (!item || item.id === currentNews.id) continue;

        let score = 0;

        if (currentNews.category && item.category === currentNews.category) {
            score += 5;
        }

        const itemText = `${item.title || ''} ${item.shortContent || ''}`.toLowerCase();
        for (const kw of keywords) {
            if (itemText.includes(kw)) {
                score += 3;
            }
        }

        // Only award small source affinity bonus if there is actual topical relevance
        if (score > 0 && currentNews.sourceId && item.sourceId === currentNews.sourceId) {
            score += 1;
        }

        if (score > 0) {
            scored.push({ item, score });
        }
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const dateCmp = compareByPubDateDesc(a.item, b.item);
        if (dateCmp !== 0) return dateCmp;
        return String(a.item.id || '').localeCompare(String(b.item.id || ''));
    });

    return scored.slice(0, limit).map((entry) => entry.item);
};
