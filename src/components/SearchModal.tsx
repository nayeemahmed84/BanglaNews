import React, { useState, useEffect, useRef, useCallback } from 'react';
import DOMPurify from 'dompurify';
import { X, Search, Clock, Loader2, Sparkles } from 'lucide-react';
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
import {
    askArchiveQuestion,
    type ArchiveRagResponse,
} from '../services/localAi/intelligenceFeatures';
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
    const [semanticEnabled, setSemanticEnabled] = useState(true);
    const [results, setResults] = useState<SearchResult[]>([]);
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
    const [loading, setLoading] = useState(false);
    const [searchError, setSearchError] = useState<string | null>(null);
    const [totalCount, setTotalCount] = useState(0);
    const [tookMs, setTookMs] = useState(0);
    const [showHistory, setShowHistory] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [ragLoading, setRagLoading] = useState(false);
    const [ragStreamText, setRagStreamText] = useState('');
    const [ragResult, setRagResult] = useState<ArchiveRagResponse | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const searchSeqRef = useRef(0);
    const suggestionSeqRef = useRef(0);

    const performSearch = useCallback(
        async (q: string, sort: NonNullable<SearchParams['sortBy']>, semantic: boolean) => {
            const seq = ++searchSeqRef.current;

            if (!q.trim()) {
                setResults([]);
                setTotalCount(0);
                setTookMs(0);
                setSearchError(null);
                setLoading(false);
                setActiveIndex(-1);
                return;
            }

            setLoading(true);
            setSearchError(null);
            try {
                const response = await searchArticles({
                    query: q,
                    limit: 50,
                    sourceIds: enabledSources,
                    category: selectedCategory !== 'All' ? selectedCategory : undefined,
                    sortBy: sort,
                    highlight: true,
                    semantic,
                });

                // Ignore stale responses if a newer search has already been issued
                if (seq !== searchSeqRef.current) return;

                setResults(response.results);
                setTotalCount(response.totalCount);
                setTookMs(response.tookMs);
                setActiveIndex(-1);

                void saveSearchHistory(q, response.totalCount).catch(console.error);
            } catch (error) {
                if (seq !== searchSeqRef.current) return;
                console.error('Search failed:', error);
                setSearchError('অনুসন্ধান করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
                setResults([]);
                setTotalCount(0);
            } finally {
                if (seq === searchSeqRef.current) {
                    setLoading(false);
                }
            }
        },
        [enabledSources, selectedCategory]
    );

    useEffect(() => {
        if (!isOpen) return;
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
            void performSearch(query, sortBy, semanticEnabled);
            const trimmed = query.trim();
            if (Array.from(trimmed).length >= 2) {
                const sSeq = ++suggestionSeqRef.current;
                getSearchSuggestions(trimmed)
                    .then((items) => {
                        if (sSeq === suggestionSeqRef.current) {
                            setSuggestions(items);
                        }
                    })
                    .catch(console.error);
            } else {
                suggestionSeqRef.current++;
                setSuggestions([]);
            }
        }, 250);

        return () => {
            if (debounceRef.current) clearTimeout(debounceRef.current);
        };
    }, [isOpen, query, sortBy, semanticEnabled, performSearch]);

    useEffect(() => {
        if (isOpen) {
            getSearchHistory().then(setHistory).catch(console.error);
            setShowHistory(!query.trim());
            inputRef.current?.focus();
        }
    }, [isOpen, query]);

    const handleAskArchive = useCallback(async () => {
        const q = query.trim();
        if (!q || ragLoading) return;
        setRagLoading(true);
        setRagStreamText('');
        setRagResult(null);
        try {
            const resp = await askArchiveQuestion(q, {
                limit: 6,
                onToken: (_delta, full) => setRagStreamText(full),
            });
            setRagResult(resp);
        } catch {
            setRagResult({
                answer: 'আর্কাইভ থেকে উত্তর তৈরি করতে সমস্যা হয়েছে।',
                citations: [],
                provider: 'Offline Archive RAG',
            });
        } finally {
            setRagLoading(false);
        }
    }, [query, ragLoading]);

    const handleResultClick = useCallback(
        (result: SearchResult) => {
            const article = searchResultToArticle(result);
            onSelectArticle?.(article);
            void saveSearchHistory(query, totalCount, result.id).catch(console.error);
            onClose();
        },
        [onSelectArticle, onClose, query, totalCount]
    );

    const handleHistoryClick = (entry: SearchHistoryEntry) => {
        setQuery(entry.query);
        setShowHistory(false);
    };

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
            return;
        }
        if (results.length === 0) return;

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((prev) => (prev + 1) % results.length);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((prev) => (prev <= 0 ? results.length - 1 : prev - 1));
        } else if (e.key === 'Enter' && activeIndex >= 0 && results[activeIndex]) {
            e.preventDefault();
            handleResultClick(results[activeIndex]);
        }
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
                            onKeyDown={handleInputKeyDown}
                            placeholder='তালাশ করুন... ("বাক্যাংশ", -বাদ, OR, যেকোনো ভাষা)'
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
                        <div className="search-controls-actions">
                            <button
                                type="button"
                                className={`search-semantic-toggle ${ragResult || ragLoading ? 'active' : ''}`}
                                onClick={() => void handleAskArchive()}
                                disabled={ragLoading}
                                title="আর্কাইভের সেরা খবরগুলো বিশ্লেষণ করে AI উত্তর নিন"
                            >
                                {ragLoading ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                                <span>আর্কাইভ AI উত্তর</span>
                            </button>
                            <button
                                type="button"
                                className={`search-semantic-toggle ${semanticEnabled ? 'active' : ''}`}
                                onClick={() => setSemanticEnabled((prev) => !prev)}
                                aria-pressed={semanticEnabled}
                                title="বাংলা ও ইংরেজি অর্থভিত্তিক (AI Semantic) অনুসন্ধান"
                            >
                                <Sparkles size={13} />
                                <span>AI অর্থভিত্তিক</span>
                            </button>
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

                    {(ragLoading || ragResult) && query.trim() && (
                        <div className="search-rag-panel fade-in" role="region" aria-label="লোকাল আর্কাইভ AI উত্তর" style={{ margin: '0 0 12px', padding: '12px 14px', borderRadius: 10, border: '1px solid rgba(99, 102, 241, 0.25)', background: 'rgba(99, 102, 241, 0.06)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, fontSize: '0.82rem', fontWeight: 600 }}>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <Sparkles size={13} /> আর্কাইভ সারসংক্ষেপ
                                </span>
                                {ragResult?.provider && (
                                    <span style={{ opacity: 0.7, fontWeight: 400 }}>{ragResult.provider}</span>
                                )}
                            </div>
                            <p style={{ margin: 0, whiteSpace: 'pre-line', fontSize: '0.9rem', lineHeight: 1.55 }}>
                                {ragResult ? ragResult.answer : ragStreamText || 'আর্কাইভের প্রতিবেদন বিশ্লেষণ করা হচ্ছে...'}
                            </p>
                            {ragResult?.citations && ragResult.citations.length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                                    {ragResult.citations.map((c, i) => (
                                        <button
                                            key={c.id}
                                            type="button"
                                            className="search-semantic-toggle"
                                            onClick={() => handleResultClick(c)}
                                        >
                                            [{i + 1}] {c.source}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {query.trim() && (
                        <div className="search-results">
                            {loading ? (
                                <div className="search-loading">
                                    <Loader2 size={24} className="spin" /> তালাশ করা হচ্ছে...
                                </div>
                            ) : searchError ? (
                                <div className="search-error" role="alert">
                                    {searchError}
                                </div>
                            ) : results.length === 0 ? (
                                <div className="search-empty">কোনো ফলাফল পাওয়া যায়নি</div>
                            ) : (
                                <ul className="search-results-list">
                                    {results.map((result, idx) => (
                                        <li
                                            key={result.id}
                                            className={idx === activeIndex ? 'active' : undefined}
                                            onClick={() => handleResultClick(result)}
                                            onMouseEnter={() => setActiveIndex(idx)}
                                        >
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
                                                        {(result.matchType === 'semantic' || result.matchType === 'hybrid') && (
                                                            <span
                                                                className="search-result-semantic-badge"
                                                                title="অর্থভিত্তিক AI মিল"
                                                            >
                                                                <Sparkles size={11} />
                                                                {result.matchType === 'hybrid' ? 'স্মার্ট মিল' : 'অর্থভিত্তিক'}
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
