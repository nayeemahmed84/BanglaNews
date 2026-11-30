import React, { useState, useEffect } from 'react';
import { Clock, Bookmark, TrendingUp, RotateCcw } from 'lucide-react';
import { estimateReadingTime } from '../utils/readingTime';
import { formatPublicationDate } from '../utils/dateUtils';
import { requestArticleSummary } from '../utils/textAnalysis';
import './NewsCard.css';

const NewsCard = ({ news, isRead, isBookmarked, isFocused, onToggleBookmark, onClick }) => {
    const { title, pubDate, isDateUnknown, image, source, sourceColor, category, isNew, isCached, sentiment, content } = news;
    const [lazySummary, setLazySummary] = useState('');
    const readTime = estimateReadingTime(content || title);

    useEffect(() => {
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

    const displaySummary = news.summary || lazySummary;

    const sentimentEmojis = {
        positive: '😊',
        neutral: '😐',
        negative: '😟'
    };

    const classes = ["news-card", "fade-in"];
    if (isRead) classes.push('read');
    if (isCached) classes.push('cached');
    if (isNew) classes.push('fresh');
    if (isFocused) classes.push('keyboard-focused');

    const handleBookmarkClick = (e) => {
        e.stopPropagation();
        if (typeof onToggleBookmark === 'function') {
            onToggleBookmark(e);
        }
    };

    return (
        <article className={classes.join(' ')}>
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
                        if (e.target.src !== window.location.origin + '/placeholder-news.jpg') {
                            e.target.src = '/placeholder-news.jpg';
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
                        {formatPublicationDate(pubDate, isDateUnknown)}
                    </span>
                    {readTime.label && (
                        <>
                            <span className="dot">•</span>
                            <span className="reading-time">{readTime.label}</span>
                        </>
                    )}
                    {(news.showCoverageBadge ?? (news.coverageCount > 1)) && news.coverageCount > 1 && (
                        <>
                            <span className="dot">•</span>
                            <span
                                className="reliability-badge top"
                                title={
                                    news.coverageSources?.length
                                        ? `উৎসসমূহ: ${news.coverageSources.join(', ')}`
                                        : `${news.coverageCount}টি উৎস কাভার করেছে`
                                }
                            >
                                <TrendingUp size={12} />
                                {news.coverageCount}টি উৎস কাভার করেছে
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
                </div>

                <h3 className="card-title">{title}</h3>
                {displaySummary && <p className="card-summary">{displaySummary}</p>}
            </div>
            </button>
        </article>
    );
};

export default NewsCard;
