import { compareByPubDateDesc } from './dateUtils';
import {
    buildArticleEmbeddingText,
    computeBuiltinSemanticVector,
    cosineSimilarity,
} from '../services/localAi/embeddingEngine';
import type { NewsArticle } from '../types';

/**
 * Deterministically scores and ranks related articles from `allNews` for `currentNews`
 * using hybrid semantic vector similarity + category + keyword overlap.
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

    const currentText = buildArticleEmbeddingText(currentNews);
    const currentVec = currentText.length >= 6 ? computeBuiltinSemanticVector(currentText) : null;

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

        // Cross-lingual & semantic similarity boost (catches paraphrased & bilingual related stories)
        if (currentVec) {
            const candidateText = buildArticleEmbeddingText(item);
            if (candidateText.length >= 6) {
                const sim = cosineSimilarity(currentVec, computeBuiltinSemanticVector(candidateText));
                if (sim >= 0.28) {
                    score += Number((sim * 12).toFixed(3));
                }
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
