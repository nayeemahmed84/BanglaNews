import { invoke } from '@tauri-apps/api/core';
import { getDatabase } from './database/index.js';
import { TAURI_DB_URL } from './database/tauriSqlAdapter.js';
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

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeRegExp(term: string): string {
    return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightTerms(text: string, terms: string[]): string {
    const escaped = escapeHtml(text);
    if (!terms.length) return escaped;
    const pattern = terms
        .map((t) => escapeRegExp(escapeHtml(t)))
        .filter(Boolean)
        .join('|');
    if (!pattern) return escaped;
    return escaped.replace(new RegExp(`(${pattern})`, 'gi'), '<mark>$1</mark>');
}

function tokenizeQuery(query: string): string[] {
    return query
        .trim()
        .replace(/["*?():]/g, ' ')
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean);
}

interface ArticleDbRow extends Record<string, unknown> {
    id: string;
    title: string;
    link: string | null;
    pub_date: string | null;
    source: string | null;
    source_id: string | null;
    category: string | null;
    image_url: string | null;
    content: string | null;
    short_content: string | null;
    fetched_at: number;
}

async function searchArticlesFallback(params: SearchParams): Promise<SearchResponse> {
    const start = performance.now();
    const terms = tokenizeQuery(params.query);
    if (terms.length === 0) {
        return { results: [], totalCount: 0, tookMs: 0, query: params.query };
    }

    const db = await getDatabase();
    const whereClauses: string[] = [];
    const bindValues: (string | number)[] = [];

    const termConditions = terms.map(() => {
        return '(title LIKE ? OR content LIKE ? OR short_content LIKE ? OR source LIKE ? OR category LIKE ?)';
    });
    whereClauses.push(`(${termConditions.join(' OR ')})`);
    for (const term of terms) {
        const pattern = `%${term}%`;
        bindValues.push(pattern, pattern, pattern, pattern, pattern);
    }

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

    if (typeof params.dateFrom === 'number') {
        whereClauses.push('fetched_at >= ?');
        bindValues.push(params.dateFrom);
    }

    if (typeof params.dateTo === 'number') {
        whereClauses.push('fetched_at <= ?');
        bindValues.push(params.dateTo);
    }

    const whereSql = whereClauses.join(' AND ');
    const rows = await db.select<ArticleDbRow>(
        `SELECT id, title, link, pub_date, source, source_id, category, image_url, content, short_content, fetched_at
         FROM articles
         WHERE ${whereSql}`,
        bindValues
    );

    const highlight = params.highlight ?? true;
    const lowerTerms = terms.map((t) => t.toLowerCase());

    const scored: SearchResult[] = rows.map((row) => {
        const title = row.title || '';
        const content = row.content || '';
        const shortContent = row.short_content || '';
        const source = row.source || '';
        const category = row.category || '';

        const titleLower = title.toLowerCase();
        const shortLower = shortContent.toLowerCase();
        const contentLower = content.toLowerCase();
        const sourceLower = source.toLowerCase();

        // Negative BM25-like score so lower (more negative) = better relevance
        let score = 0;
        for (const t of lowerTerms) {
            if (titleLower.includes(t)) score -= 10;
            if (shortLower.includes(t)) score -= 3;
            if (contentLower.includes(t)) score -= 2;
            if (sourceLower.includes(t)) score -= 1.5;
            if (category.toLowerCase().includes(t)) score -= 1.5;
        }

        const rawSnippet = shortContent || (content.length > 200 ? `${content.slice(0, 200)}…` : content);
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
            rank: score,
            highlightedTitle: highlight ? highlightTerms(title, terms) : undefined,
            highlightedContent: highlight && rawSnippet ? highlightTerms(rawSnippet, terms) : undefined,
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
        return a.rank - b.rank;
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

export async function searchArticles(params: SearchParams): Promise<SearchResponse> {
    if (isTauriRuntime()) {
        return invoke<SearchResponse>('search_articles', {
            dbName: TAURI_DB_URL,
            params,
        });
    }
    return searchArticlesFallback(params);
}

export async function getSearchSuggestions(prefix: string, limit = 10): Promise<string[]> {
    const trimmed = prefix.trim();
    if (!trimmed) return [];

    if (isTauriRuntime()) {
        return invoke<string[]>('get_search_suggestions', {
            dbName: TAURI_DB_URL,
            prefix: trimmed,
            limit,
        });
    }

    const db = await getDatabase();
    const rows = await db.select<{ title: string }>(
        'SELECT DISTINCT title FROM articles WHERE title LIKE ? ORDER BY fetched_at DESC LIMIT ?',
        [`%${trimmed}%`, limit]
    );
    return rows.map((r) => r.title).filter(Boolean);
}

export async function saveSearchHistory(
    query: string,
    resultCount: number,
    selectedResultId?: string
): Promise<void> {
    const trimmed = query.trim();
    if (!trimmed) return;

    if (isTauriRuntime()) {
        await invoke('save_search_history', {
            dbName: TAURI_DB_URL,
            query: trimmed,
            resultCount,
            selectedResultId: selectedResultId ?? null,
        });
        return;
    }

    const db = await getDatabase();
    await db.execute(
        'INSERT INTO search_history (query, result_count, selected_result_id, created_at) VALUES (?, ?, ?, ?)',
        [trimmed, resultCount, selectedResultId ?? null, Date.now()]
    );
}

export async function getSearchHistory(limit = 20): Promise<SearchHistoryEntry[]> {
    if (isTauriRuntime()) {
        return invoke<SearchHistoryEntry[]>('get_search_history', {
            dbName: TAURI_DB_URL,
            limit,
        });
    }

    const db = await getDatabase();
    const rows = await db.select<{
        query: string;
        result_count: number;
        selected_result_id: string | null;
        created_at: number;
    }>(
        'SELECT query, result_count, selected_result_id, created_at FROM search_history ORDER BY created_at DESC LIMIT ?',
        [limit]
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
