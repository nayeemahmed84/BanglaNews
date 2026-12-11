import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Clock, Bookmark, TrendingUp, RotateCcw, Check, AlertTriangle } from 'lucide-react';
import { estimateReadingTime } from '../utils/readingTime';
import { formatPublicationDate } from '../utils/dateUtils';
import { analyzeArticleIntelligence } from '../utils/feedIntelligence';
import { getCachedLocalAiConfig } from '../services/localAi/config';
import {
    requestArticleSummary,
    requestFullArticleSummary,
    subscribeArticleSummary,
    subscribeArticleDate,
} from '../utils/textAnalysis';
import type { NewsArticle } from '../types';
import './NewsCard.css';

interface NewsCardProps {
    news: NewsArticle;
    isRead?: boolean;
    isBookmarked?: boolean;
    isFocused?: boolean;
    onToggleBookmark?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    onMarkAsRead?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    onClick?: () => void;
    topAction?: React.ReactNode;
}

const NewsCard = ({ news, isRead, isBookmarked, isFocused, onToggleBookmark, onMarkAsRead, onClick, topAction }: NewsCardProps) => {
    const { title, pubDate, isDateUnknown, image, source, sourceColor, category, isNew, isCached, sentiment, content } = news;
    const articleKey = String(news.id || news.link || '');
    const [lazySummary, setLazySummary] = useState('');
    const [fullSummary, setFullSummary] = useState('');
    const [backfilledDate, setBackfilledDate] = useState<string | null>(null);
    const cardRef = useRef<HTMLElement>(null);
    const readTime = estimateReadingTime(content || title);
    const intelligence = useMemo(
        () => analyzeArticleIntelligence(news),
        [news]
    );
    const showAiBadges = getCachedLocalAiConfig().showFeedIntelligenceBadges;

    // 1. Immediate local summary from available RSS text (instant, sentence-bounded)
    useEffect(() => {
        setFullSummary('');
        setBackfilledDate(null);
        if (news.summary) return undefined;
        let cancelled = false;
        requestArticleSummary(news)
            .then((summary) => {
                if (!cancelled && summary) {
                    setLazySummary(summary);
                }
            })
            .catch(() => {
                // Summary failures never break card rendering
            });
        return () => {
            cancelled = true;
        };
    }, [news]);

    // 2. Live sync: if NewsModal or background scraper finishes a whole-article summary or backfills date, upgrade immediately
    useEffect(() => {
        if (!articleKey) return undefined;
        const unsubSummary = subscribeArticleSummary(articleKey, (updated) => {
            if (updated) setFullSummary(updated);
        });
        const unsubDate = subscribeArticleDate(articleKey, (resolvedDate) => {
            if (resolvedDate) setBackfilledDate(resolvedDate);
        });
        return () => {
            unsubSummary();
            unsubDate();
        };
    }, [articleKey]);

    // 3. Viewport lazy-upgrade: when the card scrolls into view, fetch/reuse full article & summarize
    useEffect(() => {
        const el = cardRef.current;
        if (!el || !articleKey || typeof IntersectionObserver === 'undefined') return undefined;

        let cancelled = false;
        const controller = new AbortController();
        let triggered = false;

        const observer = new IntersectionObserver(
            (entries) => {
                if (triggered || cancelled) return;
                if (entries.some((entry) => entry.isIntersecting)) {
                    triggered = true;
                    observer.disconnect();
                    requestFullArticleSummary(news, { signal: controller.signal })
                        .then((summary) => {
                            if (!cancelled && summary) {
                                setFullSummary(summary);
                            }
                        })
                        .catch(() => {
                            // Background upgrade is best-effort
                        });
                }
            },
            { rootMargin: '150px 0px' }
        );

        observer.observe(el);

        return () => {
            cancelled = true;
            controller.abort();
            observer.disconnect();
        };
    }, [articleKey, news]);

    const displaySummary = fullSummary || news.summary || lazySummary;

    const sentimentEmojis: Record<string, string> = {
        positive: '😊',
        neutral: '😐',
        negative: '😟'
    };

    const classes = ["news-card", "fade-in"];
    if (isRead) classes.push('read');
    if (isCached) classes.push('cached');
    if (isNew) classes.push('fresh');
    if (isFocused) classes.push('keyboard-focused');

    const handleBookmarkClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (typeof onToggleBookmark === 'function') {
            onToggleBookmark(e);
        }
    };

    const handleMarkReadClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!isRead && typeof onMarkAsRead === 'function') {
            onMarkAsRead(e);
        }
    };

    const coverageCount = news.coverageCount ?? 0;

    return (
        <article ref={cardRef} className={classes.join(' ')}>
            <div className="card-top-actions">
                {topAction}
                {!topAction && typeof onMarkAsRead === 'function' && (
                    <button
                        type="button"
                        className={`mark-read-btn ${isRead ? 'is-read' : ''}`}
                        onClick={handleMarkReadClick}
                        disabled={Boolean(isRead)}
                        title={isRead ? "সংবাদটি পঠিত হয়েছে" : "পঠিত হিসেবে চিহ্নিত করুন"}
                        aria-label={isRead ? "সংবাদটি পঠিত হয়েছে" : "পঠিত হিসেবে চিহ্নিত করুন"}
                        aria-pressed={Boolean(isRead)}
                    >
                        <Check size={17} />
                    </button>
                )}
                <button
                    type="button"
                    className={`bookmark-btn ${isBookmarked ? 'active' : ''}`}
                    onClick={handleBookmarkClick}
                    title={isBookmarked ? "বুকমার্ক সরান" : "বুকমার্ক করুন"}
                    aria-label={isBookmarked ? "বুকমার্ক সরান" : "বুকমার্ক করুন"}
                    aria-pressed={Boolean(isBookmarked)}
                >
                    <Bookmark size={18} fill={isBookmarked ? "currentColor" : "none"} />
                </button>
            </div>

            <button
                type="button"
                className="news-card-trigger"
                onClick={onClick}
                aria-label={title}
            >
            <div className="card-image">
                {(isRead && !isBookmarked) ? (
                    <div className="left-badge read">পড়া হয়েছে</div>
                ) : (isNew && !isRead && !isBookmarked ? (
                    <div className="left-badge new">নতুন</div>
                ) : null)}

                <img
                    src={image || '/placeholder-news.jpg'}
                    alt={title}
                    loading="lazy"
                    onError={(e) => {
                        const img = e.currentTarget;
                        if (img.src !== window.location.origin + '/placeholder-news.jpg') {
                            img.src = '/placeholder-news.jpg';
                        }
                    }}
                />
                <div className="card-badges">
                    <div className="category-badge">{category}</div>
                    {sentiment && (
                        <div className={`sentiment-badge ${sentiment}`} title={`Sentiment: ${sentiment}`}>
                            {sentimentEmojis[sentiment]}
                        </div>
                    )}
                </div>
            </div>

            <div className="card-content">
                <div className="card-meta">
                    <span className="source-name" style={{ color: sourceColor }}>
                        {source}
                    </span>
                    <span className="dot">•</span>
                    <span className="pub-date">
                        <Clock size={12} />
                        {formatPublicationDate(
                            backfilledDate || pubDate,
                            backfilledDate ? false : isDateUnknown,
                            news.cachedAt ?? news.fetchedAt ?? Date.now()
                        )}
                    </span>
                    {readTime.label && (
                        <>
                            <span className="dot">•</span>
                            <span className="reading-time">{readTime.label}</span>
                        </>
                    )}
                    {(news.showCoverageBadge ?? (coverageCount > 1)) && coverageCount > 1 && (
                        <>
                            <span className="dot">•</span>
                            <span
                                className="reliability-badge top"
                                title={
                                    news.coverageSources?.length
                                        ? `উৎসসমূহ: ${news.coverageSources.join(', ')}`
                                        : `${coverageCount}টি উৎস কাভার করেছে`
                                }
                            >
                                <TrendingUp size={12} />
                                {coverageCount}টি উৎস কাভার করেছে
                            </span>
                        </>
                    )}
                    {news.isUpdated && (
                        <>
                            <span className="dot">•</span>
                            <span className="reliability-badge updated" title="সংবাদটি আপডেট করা হয়েছে">
                                <RotateCcw size={12} />
                                আপডেট
                            </span>
                        </>
                    )}
                    {showAiBadges && intelligence.isClickbait && (
                        <>
                            <span className="dot">•</span>
                            <span
                                className="reliability-badge clickbait-flag"
                                title={`ক্লিকবেট ইঙ্গিত: ${intelligence.clickbaitReasons.join(', ')}`}
                            >
                                <AlertTriangle size={11} />
                                ক্লিকবেট
                            </span>
                        </>
                    )}
                </div>

                <h3 className="card-title">{title}</h3>
                {displaySummary && <p className="card-summary">{displaySummary}</p>}
            </div>
            </button>
        </article>
    );
};

export default NewsCard;
