import React, { useState, useEffect, useRef, useCallback } from 'react';
import DOMPurify from 'dompurify';
import { X, Search, Clock, Loader2 } from 'lucide-react';
import {
    searchArticles,
    getSearchSuggestions,
    getSearchHistory,
    saveSearchHistory,
    searchResultToArticle,
    type SearchResult,
    type SearchHistoryEntry,
    type SearchParams,
} from '../services/search';
import type { NewsArticle } from '../types';
import './SearchModal.css';

export interface SearchModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSelectArticle?: (article: NewsArticle) => void;
    selectedCategory?: string;
    enabledSources?: string[];
}

function sanitizeHighlight(html: string): string {
    return DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ['mark'],
        ALLOWED_ATTR: [],
    });
}

export const SearchModal: React.FC<SearchModalProps> = ({
    isOpen,
    onClose,
    onSelectArticle,
    selectedCategory = 'All',
    enabledSources,
}) => {
    const [query, setQuery] = useState('');
    const [sortBy, setSortBy] = useState<NonNullable<SearchParams['sortBy']>>('relevance');
    const [results, setResults] = useState<SearchResult[]>([]);
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
    const [loading, setLoading] = useState(false);
    const [totalCount, setTotalCount] = useState(0);
    const [tookMs, setTookMs] = useState(0);
    const [showHistory, setShowHistory] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const performSearch = useCallback(
        async (q: string, sort: NonNullable<SearchParams['sortBy']>) => {
            if (!q.trim()) {
                setResults([]);
                setTotalCount(0);
                setTookMs(0);
                return;
            }

            setLoading(true);
            try {
                const response = await searchArticles({
                    query: q,
                    limit: 50,
                    sourceIds: enabledSources,
                    category: selectedCategory !== 'All' ? selectedCategory : undefined,
                    sortBy: sort,
                    highlight: true,
                });

                setResults(response.results);
                setTotalCount(response.totalCount);
                setTookMs(response.tookMs);

                await saveSearchHistory(q, response.totalCount);
            } catch (error) {
                console.error('Search failed:', error);
            } finally {
                setLoading(false);
            }
        },
        [enabledSources, selectedCategory]
    );

    useEffect(() => {
        if (!isOpen) return;
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
            void performSearch(query, sortBy);
            if (query.trim().length >= 2) {
                getSearchSuggestions(query).then(setSuggestions).catch(console.error);
            } else {
                setSuggestions([]);
            }
        }, 300);

        return () => {
            if (debounceRef.current) clearTimeout(debounceRef.current);
        };
    }, [isOpen, query, sortBy, performSearch]);

    useEffect(() => {
        if (isOpen) {
            getSearchHistory().then(setHistory).catch(console.error);
            setShowHistory(!query.trim());
            inputRef.current?.focus();
        }
    }, [isOpen, query]);

    const handleResultClick = (result: SearchResult) => {
        const article = searchResultToArticle(result);
        onSelectArticle?.(article);
        void saveSearchHistory(query, totalCount, result.id).catch(console.error);
        onClose();
    };

    const handleHistoryClick = (entry: SearchHistoryEntry) => {
        setQuery(entry.query);
        setShowHistory(false);
    };

    if (!isOpen) return null;

    return (
        <div
            className="search-modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="পূর্ণ-পাঠ্য অনুসন্ধান"
            onClick={onClose}
        >
            <div className="search-modal" onClick={(e) => e.stopPropagation()}>
                <div className="search-header">
                    <div className="search-input-wrapper">
                        <Search size={20} className="search-icon" />
                        <input
                            ref={inputRef}
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="তালাশ করুন... (টাইটেল, কনটেন্ট, উৎস, ক্যাটাগরি)"
                            className="search-input"
                            autoComplete="off"
                        />
                        {loading && <Loader2 size={20} className="search-loader spin" />}
                        {query && (
                            <button
                                type="button"
                                onClick={() => setQuery('')}
                                className="search-clear"
                                aria-label="Clear"
                            >
                                <X size={18} />
                            </button>
                        )}
                    </div>
                    <button type="button" onClick={onClose} className="search-close-btn">
                        বন্ধ
                    </button>
                </div>

                {query.trim() && (
                    <div className="search-controls">
                        <span>
                            {totalCount} টি ফলাফল <span className="search-time">({tookMs}ms)</span>
                        </span>
                        <select
                            aria-label="Sort results"
                            className="search-sort-select"
                            value={sortBy}
                            onChange={(e) =>
                                setSortBy(e.target.value as NonNullable<SearchParams['sortBy']>)
                            }
                        >
                            <option value="relevance">প্রাসঙ্গিকতা</option>
                            <option value="dateDesc">নতুন আগে</option>
                            <option value="dateAsc">পুরাতন আগে</option>
                            <option value="source">উৎস অনুযায়ী</option>
                        </select>
                    </div>
                )}

                <div className="search-body">
                    {showHistory && history.length > 0 && !query && (
                        <div className="search-history">
                            <div className="search-history-header">
                                <Clock size={16} />
                                <span>সাম্প্রতিক তালাশ</span>
                            </div>
                            <ul>
                                {history.map((entry, i) => (
                                    <li key={`${entry.query}-${entry.createdAt}-${i}`} onClick={() => handleHistoryClick(entry)}>
                                        <span>{entry.query}</span>
                                        <span className="history-meta">
                                            {entry.resultCount} ফলাফল ·{' '}
                                            {new Date(entry.createdAt).toLocaleDateString('bn-BD')}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {suggestions.length > 0 && !loading && !showHistory && (
                        <div className="search-suggestions">
                            <div className="search-suggestions-header">প্রস্তাবনা</div>
                            <ul>
                                {suggestions.map((s, i) => (
                                    <li key={`${s}-${i}`} onClick={() => setQuery(s)}>
                                        <Search size={16} />
                                        <span>{s}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {query.trim() && (
                        <div className="search-results">
                            {loading ? (
                                <div className="search-loading">
                                    <Loader2 size={24} className="spin" /> তালাশ করা হচ্ছে...
                                </div>
                            ) : results.length === 0 ? (
                                <div className="search-empty">কোনো ফলাফল পাওয়া যায়নি</div>
                            ) : (
                                <ul className="search-results-list">
                                    {results.map((result) => (
                                        <li key={result.id} onClick={() => handleResultClick(result)}>
                                            <div className="search-result-item">
                                                {result.image && (
                                                    <img
                                                        src={result.image}
                                                        alt=""
                                                        className="search-result-image"
                                                        loading="lazy"
                                                    />
                                                )}
                                                <div className="search-result-content">
                                                    <div className="search-result-title">
                                                        {result.highlightedTitle ? (
                                                            <span
                                                                dangerouslySetInnerHTML={{
                                                                    __html: sanitizeHighlight(result.highlightedTitle),
                                                                }}
                                                            />
                                                        ) : (
                                                            result.title
                                                        )}
                                                    </div>
                                                    <div className="search-result-meta">
                                                        <span
                                                            className="search-result-source"
                                                            style={{ color: result.sourceColor || undefined }}
                                                        >
                                                            {result.source}
                                                        </span>
                                                        {result.pubDate && (
                                                            <span className="search-result-date">
                                                                {new Date(result.pubDate).toLocaleDateString('bn-BD')}
                                                            </span>
                                                        )}
                                                        {result.category && (
                                                            <span className="search-result-category">
                                                                {result.category}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="search-result-snippet">
                                                        {result.highlightedContent ? (
                                                            <span
                                                                dangerouslySetInnerHTML={{
                                                                    __html: sanitizeHighlight(result.highlightedContent),
                                                                }}
                                                            />
                                                        ) : (
                                                            result.snippet
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default SearchModal;
