import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Clock, Bookmark, TrendingUp, RotateCcw, Check, AlertTriangle, Sparkles, Image as ImageIcon } from 'lucide-react';
import { estimateReadingTime } from '../utils/readingTime';
import { formatPublicationDate } from '../utils/dateUtils';
import { analyzeArticleIntelligence } from '../utils/feedIntelligence';
import { extractHighlightTerms, splitTextBySearchTerms } from '../utils/searchUtils';
import { stripLeadingDecorativeSymbols } from '../utils/articleCleaner';
import {
    getCachedLocalAiConfig,
    hasConfiguredLocalLlm,
    subscribeLocalAiConfig,
    type LocalAiConfig,
} from '../services/localAi/config';
import { summarizeWholeArticleLocally } from '../services/localAi/aiFeatures';
import { rewriteClickbaitHeadline } from '../services/localAi/intelligenceFeatures';
import { getArticleById } from '../services/database/repositories/articlesRepository';
import {
    getCachedFullArticleSummary,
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
    onOpenPhotoCard?: (article: NewsArticle) => void;
    onClick?: () => void;
    topAction?: React.ReactNode;
    searchQuery?: string;
}

const NewsCard = ({ news, isRead, isBookmarked, isFocused, onToggleBookmark, onMarkAsRead, onOpenPhotoCard, onClick, topAction, searchQuery }: NewsCardProps) => {
    const { title, pubDate, isDateUnknown, image, source, sourceColor, category, isNew, isCached, sentiment, content } = news;
    const articleKey = String(news.id || news.link || '');
    const [lazySummary, setLazySummary] = useState('');
    const [fullSummary, setFullSummary] = useState(() => getCachedFullArticleSummary(articleKey));
    const [backfilledDate, setBackfilledDate] = useState<string | null>(null);
    const [aiConfig, setAiConfig] = useState<LocalAiConfig>(() => getCachedLocalAiConfig());
    const [rewrittenTitle, setRewrittenTitle] = useState<string | null>(null);
    const [rewritingTitle, setRewritingTitle] = useState(false);
    const cardRef = useRef<HTMLElement>(null);
    const readTime = estimateReadingTime(content || title);
    const intelligence = useMemo(
        () => analyzeArticleIntelligence(news),
        [news]
    );
    const showAiBadges = aiConfig.showFeedIntelligenceBadges;

    useEffect(() => subscribeLocalAiConfig(setAiConfig), []);

    // 1. Immediate local summary from available RSS text (instant, sentence-bounded)
    useEffect(() => {
        setFullSummary(getCachedFullArticleSummary(articleKey));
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
    }, [articleKey, news]);

    // 2. Live sync: if NewsModal, AI Q&A, ShareCard, or background scraper finishes a whole-article summary or backfills date, upgrade immediately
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

    // 3. Viewport lazy-upgrade: when the card scrolls into view, fetch/reuse full article & summarize,
    //    plus optionally run a serial Local LLM enhancement (aborted cleanly if user scrolls past)
    useEffect(() => {
        const el = cardRef.current;
        if (!el || !articleKey || typeof IntersectionObserver === 'undefined') return undefined;

        let cancelled = false;
        const scrapeController = new AbortController();
        let llmController: AbortController | null = null;
        let scrapeTriggered = false;
        let llmCompleted = false;

        const maybeRunLocalLlmUpgrade = async (signal: AbortSignal) => {
            if (
                cancelled ||
                signal.aborted ||
                llmCompleted ||
                !aiConfig.autoLocalLlmCardSummaries ||
                !hasConfiguredLocalLlm(aiConfig)
            ) {
                return;
            }
            let body = news.contentHtml || news.content || '';
            if (body.length < 300 && news.id) {
                try {
                    const cachedArt = await getArticleById(news.id);
                    const cachedBody = cachedArt?.contentHtml || cachedArt?.content || '';
                    if (cachedBody.length > body.length) {
                        body = cachedBody;
                    }
                } catch {
                    // Best-effort lookup
                }
            }
            if (cancelled || signal.aborted || body.length < 120) return;

            const result = await summarizeWholeArticleLocally(
                {
                    id: articleKey,
                    link: news.link,
                    title: news.title,
                    content: body,
                    summary: news.summary,
                    source: news.source,
                },
                {
                    preset: 'card',
                    allowLocalLlm: true,
                    signal,
                }
            );
            if (!cancelled && !signal.aborted && result.summary) {
                setFullSummary(result.summary);
                if (result.isLlm) {
                    llmCompleted = true;
                }
            }
        };

        const observer = new IntersectionObserver(
            (entries) => {
                if (cancelled) return;
                const isVisible = entries.some((entry) => entry.isIntersecting);

                if (!isVisible) {
                    // Cancel pending queued Local LLM job if card scrolls out of viewport
                    if (llmController && !llmCompleted) {
                        llmController.abort();
                        llmController = null;
                    }
                    return;
                }

                if (!scrapeTriggered) {
                    scrapeTriggered = true;
                    requestFullArticleSummary(news, { signal: scrapeController.signal })
                        .then((summary) => {
                            if (cancelled) return;
                            if (summary) {
                                setFullSummary(summary);
                            }
                            if (aiConfig.autoLocalLlmCardSummaries && hasConfiguredLocalLlm(aiConfig)) {
                                llmController = new AbortController();
                                void maybeRunLocalLlmUpgrade(llmController.signal);
                            } else {
                                observer.disconnect();
                            }
                        })
                        .catch(() => {
                            // Background upgrade is best-effort
                        });
                } else if (
                    !llmCompleted &&
                    !llmController &&
                    aiConfig.autoLocalLlmCardSummaries &&
                    hasConfiguredLocalLlm(aiConfig)
                ) {
                    llmController = new AbortController();
                    void maybeRunLocalLlmUpgrade(llmController.signal);
                }
            },
            { rootMargin: '150px 0px' }
        );

        observer.observe(el);

        return () => {
            cancelled = true;
            scrapeController.abort();
            llmController?.abort();
            observer.disconnect();
        };
    }, [articleKey, news, aiConfig.autoLocalLlmCardSummaries, aiConfig.enabled, aiConfig.chatModel, aiConfig.localProvider]);

    const displaySummary = stripLeadingDecorativeSymbols(fullSummary || news.summary || lazySummary);
    const isWholeArticleSummary = Boolean(fullSummary);
    const highlightTerms = useMemo(
        () => extractHighlightTerms(searchQuery || ''),
        [searchQuery]
    );
    const renderHighlighted = (text: string) => {
        if (!text || highlightTerms.length === 0) return text;
        const segments = splitTextBySearchTerms(text, highlightTerms);
        if (segments.length === 1 && !segments[0].matched) return text;
        return segments.map((seg, idx) =>
            seg.matched ? (
                <mark key={idx} className="search-highlight">
                    {seg.text}
                </mark>
            ) : (
                seg.text
            )
        );
    };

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

    const handlePhotoCardClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (typeof onOpenPhotoCard === 'function') {
            onOpenPhotoCard(news);
        }
    };

    const handleDeClickbait = async (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (rewritingTitle) return;
        if (rewrittenTitle) {
            setRewrittenTitle(null);
            return;
        }
        setRewritingTitle(true);
        try {
            const res = await rewriteClickbaitHeadline(news);
            if (res.isRewritten && res.factualHeadline) {
                setRewrittenTitle(res.factualHeadline);
            }
        } finally {
            setRewritingTitle(false);
        }
    };

    const coverageCount = news.coverageCount ?? 0;

    return (
        <article ref={cardRef} className={classes.join(' ')}>
            <div className="card-top-actions">
                {typeof onOpenPhotoCard === 'function' && (
                    <button
                        type="button"
                        className="photo-card-quick-btn"
                        onClick={handlePhotoCardClick}
                        title="ফটো কার্ড তৈরি করুন"
                        aria-label="ফটো কার্ড তৈরি করুন"
                    >
                        <ImageIcon size={16} />
                    </button>
                )}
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
                        {renderHighlighted(source)}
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
                    {showAiBadges && news.isNearDuplicate && (
                        <>
                            <span className="dot">•</span>
                            <span
                                className="reliability-badge"
                                title={`অন্য উৎসের অনুরূপ প্রতিবেদন (${Math.round((news.nearDuplicateSimilarity ?? 0.92) * 100)}% মিল)`}
                            >
                                অনুরূপ কপি
                            </span>
                        </>
                    )}
                    {showAiBadges && intelligence.isClickbait && (
                        <>
                            <span className="dot">•</span>
                            <button
                                type="button"
                                className="reliability-badge clickbait-flag"
                                onClick={handleDeClickbait}
                                title={`ক্লিকবেট ইঙ্গিত: ${intelligence.clickbaitReasons.join(', ')} — ক্লিক করে সহজ শিরোনাম দেখুন`}
                                style={{ border: 'none', cursor: 'pointer' }}
                            >
                                <AlertTriangle size={11} />
                                {rewritingTitle ? 'সাজানো হচ্ছে...' : rewrittenTitle ? 'মূল শিরোনাম' : 'ক্লিকবেট · সহজ করুন'}
                            </button>
                        </>
                    )}
                </div>

                <h3 className="card-title">{renderHighlighted(rewrittenTitle || title)}</h3>
                {displaySummary && (
                    <p
                        className={`card-summary ${isWholeArticleSummary ? 'card-summary--ai' : ''}`}
                        title={isWholeArticleSummary ? 'সম্পূর্ণ সংবাদের লোকাল AI সারাংশ' : undefined}
                    >
                        {isWholeArticleSummary && (
                            <Sparkles size={12} className="card-summary-ai-icon" aria-hidden="true" />
                        )}
                        {renderHighlighted(displaySummary)}
                    </p>
                )}
            </div>
            </button>
        </article>
    );
};

export default NewsCard;
