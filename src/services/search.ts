import { invoke } from '@tauri-apps/api/core';
import { getDatabase } from './database/index.js';
import { TAURI_DB_URL } from './database/tauriSqlAdapter.js';
import {
    buildContextSnippet,
    highlightSearchTerms,
    normalizeForSearch,
    parseSearchQuery,
    scoreDocumentMatch,
} from '../utils/searchUtils.js';
import { isUnscrapableMediaArticle } from '../utils/mediaArticleFilter.js';
import {
    cosineSimilarity,
    embedText,
    ensureArticleEmbeddings,
} from './localAi/embeddingEngine.js';
import type { NewsArticle } from '../types';

export interface SearchParams {
    query: string;
    limit?: number;
    offset?: number;
    sourceIds?: string[];
    category?: string;
    dateFrom?: number;
    dateTo?: number;
    sortBy?: 'relevance' | 'dateDesc' | 'dateAsc' | 'source';
    highlight?: boolean;
    semantic?: boolean;
}

export interface SearchResult {
    id: string;
    title: string;
    link: string;
    pubDate?: string;
    source: string;
    sourceId: string;
    sourceColor?: string;
    category?: string;
    image?: string;
    snippet: string;
    rank: number;
    highlightedTitle?: string;
    highlightedContent?: string;
    matchType?: 'lexical' | 'semantic' | 'hybrid';
    semanticScore?: number;
}

export interface SearchResponse {
    results: SearchResult[];
    totalCount: number;
    tookMs: number;
    query: string;
}

export interface SearchHistoryEntry {
    query: string;
    resultCount: number;
    selectedResultId?: string;
    createdAt: number;
}

function isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

interface ArticleDbRow extends Record<string, unknown> {
    id: string;
    title: string;
    link: string | null;
    pub_date: string | null;
    source: string | null;
    source_id: string | null;
    category: string | null;
    author?: string | null;
    image_url: string | null;
    content: string | null;
    short_content: string | null;
    fetched_at: number;
}

async function searchArticlesFallback(params: SearchParams): Promise<SearchResponse> {
    const start = performance.now();
    const parsed = parseSearchQuery(params.query);
    if (parsed.positiveTerms.length === 0) {
        return { results: [], totalCount: 0, tookMs: 0, query: params.query };
    }

    const db = await getDatabase();
    const whereClauses: string[] = [];
    const bindValues: (string | number)[] = [];

    if (params.sourceIds && params.sourceIds.length > 0) {
        const validSources = params.sourceIds.filter((s) => s.trim().length > 0);
        if (validSources.length > 0) {
            whereClauses.push(`source_id IN (${validSources.map(() => '?').join(',')})`);
            bindValues.push(...validSources);
        }
    }

    if (params.category && params.category !== 'All') {
        whereClauses.push('category = ?');
        bindValues.push(params.category);
    }

    if (typeof params.dateFrom === 'number' && Number.isFinite(params.dateFrom)) {
        whereClauses.push('fetched_at >= ?');
        bindValues.push(params.dateFrom);
    }

    if (typeof params.dateTo === 'number' && Number.isFinite(params.dateTo)) {
        whereClauses.push('fetched_at <= ?');
        bindValues.push(params.dateTo);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = await db.select<ArticleDbRow>(
        `SELECT id, title, link, pub_date, source, source_id, category, author, image_url, content, short_content, fetched_at
         FROM articles
         ${whereSql}`,
        bindValues
    );

    const highlight = params.highlight ?? true;
    const strictMatches: { row: ArticleDbRow; rank: number; matchedTerms: number }[] = [];
    const partialMatches: { row: ArticleDbRow; rank: number; matchedTerms: number }[] = [];

    for (const row of rows) {
        if (
            isUnscrapableMediaArticle({
                link: row.link,
                content: row.content,
                shortContent: row.short_content,
            })
        ) {
            continue;
        }
        const score = scoreDocumentMatch(
            {
                title: row.title,
                shortContent: row.short_content,
                content: row.content,
                source: row.source,
                sourceId: row.source_id,
                category: row.category,
                author: row.author,
            },
            parsed
        );

        if (score.strictMatch) {
            strictMatches.push({ row, rank: score.rank, matchedTerms: score.matchedTerms });
        } else if (score.partialMatch) {
            partialMatches.push({ row, rank: score.rank, matchedTerms: score.matchedTerms });
        }
    }

    const matched = strictMatches.length > 0 ? strictMatches : partialMatches;

    const scored: SearchResult[] = matched.map(({ row, rank }) => {
        const title = row.title || '';
        const content = row.content || '';
        const shortContent = row.short_content || '';
        const source = row.source || '';

        const rawSnippet = buildContextSnippet(content, shortContent, parsed.positiveTerms, 200);
        return {
            id: row.id,
            title,
            link: row.link || '',
            pubDate: row.pub_date || undefined,
            source,
            sourceId: row.source_id || '',
            category: row.category || undefined,
            image: row.image_url || undefined,
            snippet: rawSnippet,
            rank,
            highlightedTitle: highlight ? highlightSearchTerms(title, parsed.positiveTerms) : undefined,
            highlightedContent:
                highlight && rawSnippet ? highlightSearchTerms(rawSnippet, parsed.positiveTerms) : undefined,
        };
    });

    const sortBy = params.sortBy ?? 'relevance';
    scored.sort((a, b) => {
        if (sortBy === 'dateDesc') {
            return (b.pubDate || '').localeCompare(a.pubDate || '');
        }
        if (sortBy === 'dateAsc') {
            return (a.pubDate || '').localeCompare(b.pubDate || '');
        }
        if (sortBy === 'source') {
            return a.source.localeCompare(b.source);
        }
        if (a.rank !== b.rank) return a.rank - b.rank;
        return (b.pubDate || '').localeCompare(a.pubDate || '');
    });

    const offset = Math.max(0, params.offset ?? 0);
    const limit = Math.max(1, Math.min(200, params.limit ?? 50));

    return {
        results: scored.slice(offset, offset + limit),
        totalCount: scored.length,
        tookMs: Math.round(performance.now() - start),
        query: params.query,
    };
}

async function augmentWithSemanticSearch(
    baseResponse: SearchResponse,
    params: SearchParams
): Promise<SearchResponse> {
    if (params.semantic === false) return baseResponse;
    const trimmed = params.query.trim();
    if (trimmed.length < 2) return baseResponse;

    try {
        const start = performance.now();
        const parsed = parseSearchQuery(params.query);
        // Respect strict boolean negation / exact-phrase queries without fuzzy semantic expansion
        if (parsed.positiveTerms.length === 0 || parsed.excluded.length > 0 || parsed.phrases.length > 0) {
            return baseResponse;
        }
        const semanticQueryText = parsed.positiveTerms.join(' ').trim();
        if (semanticQueryText.length < 2) return baseResponse;

        const db = await getDatabase();
        const whereClauses: string[] = [];
        const bindValues: (string | number)[] = [];

        if (params.sourceIds && params.sourceIds.length > 0) {
            const validSources = params.sourceIds.filter((s) => s.trim().length > 0);
            if (validSources.length > 0) {
                whereClauses.push(`source_id IN (${validSources.map(() => '?').join(',')})`);
                bindValues.push(...validSources);
            }
        }
        if (params.category && params.category !== 'All') {
            whereClauses.push('category = ?');
            bindValues.push(params.category);
        }
        if (typeof params.dateFrom === 'number' && Number.isFinite(params.dateFrom)) {
            whereClauses.push('fetched_at >= ?');
            bindValues.push(params.dateFrom);
        }
        if (typeof params.dateTo === 'number' && Number.isFinite(params.dateTo)) {
            whereClauses.push('fetched_at <= ?');
            bindValues.push(params.dateTo);
        }

        const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
        const rows = await db.select<ArticleDbRow>(
            `SELECT id, title, link, pub_date, source, source_id, category, author, image_url, content, short_content, fetched_at
             FROM articles
             ${whereSql}
             ORDER BY fetched_at DESC
             LIMIT 350`,
            bindValues
        );

        const eligibleRows = rows.filter((row) => {
            if (
                isUnscrapableMediaArticle({
                    link: row.link,
                    content: row.content,
                    shortContent: row.short_content,
                })
            ) {
                return false;
            }
            if (parsed.excluded.length > 0) {
                const hay = normalizeForSearch(
                    `${row.title || ''} ${row.short_content || ''} ${row.content || ''}`
                );
                for (const neg of parsed.excluded) {
                    if (neg && hay.includes(neg)) return false;
                }
            }
            return true;
        });
        if (eligibleRows.length === 0) return baseResponse;

        const { vector: queryVec } = await embedText(semanticQueryText, 'query');
        const articlesForEmbed: Partial<NewsArticle>[] = eligibleRows.map((r) => ({
            id: r.id,
            title: r.title,
            shortContent: r.short_content || '',
            content: r.content || '',
        }));
        const { vectors } = await ensureArticleEmbeddings(articlesForEmbed, {
            persist: true,
            maxCompute: 250,
        });

        const semanticHits: Array<{ row: ArticleDbRow; sim: number }> = [];
        const minSim = 0.36;
        for (const row of eligibleRows) {
            const docVec = vectors.get(row.id);
            if (!docVec) continue;
            const sim = cosineSimilarity(queryVec, docVec);
            if (sim >= minSim) {
                semanticHits.push({ row, sim });
            }
        }

        if (semanticHits.length === 0) {
            return baseResponse;
        }

        semanticHits.sort((a, b) => b.sim - a.sim);

        // Reciprocal Rank Fusion (RRF) blending lexical + semantic ranks
        const rrfK = 40;
        const merged = new Map<string, { item: SearchResult; rrf: number }>();

        baseResponse.results.forEach((item, idx) => {
            merged.set(item.id, {
                item: { ...item, matchType: 'lexical' },
                rrf: 1.25 / (rrfK + idx + 1),
            });
        });

        const highlight = params.highlight ?? true;

        semanticHits.slice(0, 60).forEach(({ row, sim }, idx) => {
            const semanticContribution = (1.0 / (rrfK + idx + 1)) * (0.65 + sim);
            const existing = merged.get(row.id);
            if (existing) {
                existing.rrf += semanticContribution;
                existing.item.matchType = 'hybrid';
                existing.item.semanticScore = Math.round(sim * 100);
            } else {
                const title = row.title || '';
                const content = row.content || '';
                const shortContent = row.short_content || '';
                const rawSnippet =
                    buildContextSnippet(content, shortContent, parsed.positiveTerms, 200) ||
                    (shortContent || content).replace(/<[^>]+>/g, ' ').trim().slice(0, 200);
                merged.set(row.id, {
                    item: {
                        id: row.id,
                        title,
                        link: row.link || '',
                        pubDate: row.pub_date || undefined,
                        source: row.source || '',
                        sourceId: row.source_id || '',
                        category: row.category || undefined,
                        image: row.image_url || undefined,
                        snippet: rawSnippet,
                        rank: -(sim * 10),
                        highlightedTitle: highlight
                            ? highlightSearchTerms(title, parsed.positiveTerms)
                            : undefined,
                        highlightedContent:
                            highlight && rawSnippet
                                ? highlightSearchTerms(rawSnippet, parsed.positiveTerms)
                                : undefined,
                        matchType: 'semantic',
                        semanticScore: Math.round(sim * 100),
                    },
                    rrf: semanticContribution,
                });
            }
        });

        const sortBy = params.sortBy ?? 'relevance';
        const finalList = Array.from(merged.values());
        finalList.sort((a, b) => {
            if (sortBy === 'dateDesc') {
                return (b.item.pubDate || '').localeCompare(a.item.pubDate || '');
            }
            if (sortBy === 'dateAsc') {
                return (a.item.pubDate || '').localeCompare(b.item.pubDate || '');
            }
            if (sortBy === 'source') {
                return a.item.source.localeCompare(b.item.source);
            }
            if (b.rrf !== a.rrf) return b.rrf - a.rrf;
            return (b.item.pubDate || '').localeCompare(a.item.pubDate || '');
        });

        const offset = Math.max(0, params.offset ?? 0);
        const limit = Math.max(1, Math.min(200, params.limit ?? 50));

        return {
            results: finalList.slice(offset, offset + limit).map((e) => e.item),
            totalCount: finalList.length,
            tookMs: baseResponse.tookMs + Math.round(performance.now() - start),
            query: params.query,
        };
    } catch {
        return baseResponse;
    }
}

export async function searchArticles(params: SearchParams): Promise<SearchResponse> {
    let base: SearchResponse;
    if (isTauriRuntime()) {
        try {
            base = await invoke<SearchResponse>('search_articles', {
                dbName: TAURI_DB_URL,
                params,
            });
            return augmentWithSemanticSearch(base, params);
        } catch (err) {
            console.warn('Tauri FTS search failed, falling back to Unicode search:', err);
        }
    }
    base = await searchArticlesFallback(params);
    return augmentWithSemanticSearch(base, params);
}

export async function getSearchSuggestions(prefix: string, limit = 10): Promise<string[]> {
    const trimmed = prefix.trim();
    if (!trimmed) return [];

    const clampedLimit = Math.max(1, Math.min(50, limit));

    if (isTauriRuntime()) {
        try {
            return await invoke<string[]>('get_search_suggestions', {
                dbName: TAURI_DB_URL,
                prefix: trimmed,
                limit: clampedLimit,
            });
        } catch (err) {
            console.warn('Tauri search suggestions failed, falling back:', err);
        }
    }

    const normPrefix = normalizeForSearch(trimmed);
    if (!normPrefix) return [];

    const db = await getDatabase();
    const rows = await db.select<{ title: string; fetched_at: number }>(
        'SELECT title, fetched_at FROM articles ORDER BY fetched_at DESC LIMIT 500'
    );

    const seen = new Set<string>();
    const prefixMatches: string[] = [];
    const containsMatches: string[] = [];

    for (const row of rows) {
        const title = (row.title || '').trim();
        if (!title || seen.has(title)) continue;
        const normTitle = normalizeForSearch(title);
        if (!normTitle.includes(normPrefix)) continue;

        seen.add(title);
        if (normTitle.startsWith(normPrefix)) {
            prefixMatches.push(title);
        } else {
            containsMatches.push(title);
        }
        if (prefixMatches.length >= clampedLimit) break;
    }

    return [...prefixMatches, ...containsMatches].slice(0, clampedLimit);
}

export async function saveSearchHistory(
    query: string,
    resultCount: number,
    selectedResultId?: string
): Promise<void> {
    const trimmed = query.trim();
    if (!trimmed) return;

    if (isTauriRuntime()) {
        try {
            await invoke('save_search_history', {
                dbName: TAURI_DB_URL,
                query: trimmed,
                resultCount,
                selectedResultId: selectedResultId ?? null,
            });
            return;
        } catch (err) {
            console.warn('Tauri save_search_history failed, falling back:', err);
        }
    }

    const db = await getDatabase();
    // Deduplicate identical queries so recent history stays clean
    await db.execute('DELETE FROM search_history WHERE query = ?', [trimmed]);
    await db.execute(
        'INSERT INTO search_history (query, result_count, selected_result_id, created_at) VALUES (?, ?, ?, ?)',
        [trimmed, resultCount, selectedResultId ?? null, Date.now()]
    );
}

export async function getSearchHistory(limit = 20): Promise<SearchHistoryEntry[]> {
    const clampedLimit = Math.max(1, Math.min(100, limit));

    if (isTauriRuntime()) {
        try {
            return await invoke<SearchHistoryEntry[]>('get_search_history', {
                dbName: TAURI_DB_URL,
                limit: clampedLimit,
            });
        } catch (err) {
            console.warn('Tauri get_search_history failed, falling back:', err);
        }
    }

    const db = await getDatabase();
    const rows = await db.select<{
        query: string;
        result_count: number;
        selected_result_id: string | null;
        created_at: number;
    }>(
        'SELECT query, result_count, selected_result_id, created_at FROM search_history ORDER BY created_at DESC LIMIT ?',
        [clampedLimit]
    );

    return rows.map((row) => ({
        query: row.query,
        resultCount: Number(row.result_count) || 0,
        selectedResultId: row.selected_result_id || undefined,
        createdAt: Number(row.created_at) || 0,
    }));
}

export function searchResultToArticle(result: SearchResult): NewsArticle {
    return {
        id: result.id,
        title: result.title,
        link: result.link,
        pubDate: result.pubDate ? new Date(result.pubDate) : null,
        isDateUnknown: !result.pubDate,
        content: result.snippet,
        shortContent: result.snippet,
        image: result.image || null,
        source: result.source,
        sourceId: result.sourceId,
        sourceColor: result.sourceColor || '',
        category: result.category || 'General',
        sentiment: 'neutral',
        summary: null,
    };
}
