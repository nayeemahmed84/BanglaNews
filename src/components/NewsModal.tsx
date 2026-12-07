import React, { useState, useEffect, useMemo, useRef, lazy } from 'react';
import { X, ExternalLink, Clock, Link2, Check, Loader, Image, Plus, Minus, Bookmark, ChevronLeft, ChevronRight, History, RotateCcw, Wifi, WifiOff } from 'lucide-react';
import { scrapeArticle, cleanArticleDom, isFooterOrBoilerplate, isBodyRelevantToTitle } from '../services/articleScraper';
import {
    formatArticleHtmlForReadability,
    formatPlainTextForReadability,
    createEmptyCleanerObservation,
    type LearnedCleanerProfile,
} from '../utils/articleCleaner';
import {
    getLearnedCleanerProfile,
    recordCleanerObservations,
} from '../services/database/repositories/boilerplateRepository';
import { normalizeHostname } from '../services/database/repositories/scraperProfileRepository';
import { summarizeAndCacheFullArticle } from '../utils/textAnalysis';
import { estimateReadingTime } from '../utils/readingTime';
import { saveForOffline, removeOfflineArticle, isArticleSaved } from '../services/offlineStorage';
import {
    getPreference,
    setPreference,
    PREFERENCE_KEYS,
} from '../services/database/repositories/preferencesRepository';
import {
    getArticleById,
    updateArticleFullContent,
} from '../services/database/repositories/articlesRepository';
import { sanitizeArticleHtmlResult } from '../utils/sanitizeHtml';
import { formatPublicationDate } from '../utils/dateUtils';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import { useArticleEngagementTracker } from '../hooks/useArticleEngagementTracker';
import type { ArticleEngagementSignal } from '../services/interestProfile';
import LazyFeatureBoundary from './LazyFeatureBoundary';
import RelatedNews from './RelatedNews';
import type { NewsArticle } from '../types';
import './NewsModal.css';

const ShareCard = lazy(() => import('./ShareCard'));

interface NewsModalProps {
    news: NewsArticle;
    onClose: () => void;
    isBookmarked?: boolean;
    onToggleBookmark?: () => void;
    allNews?: NewsArticle[];
    onArticleClick?: (article: NewsArticle) => void;
    onPrev?: () => void;
    onNext?: () => void;
    hasPrev?: boolean;
    hasNext?: boolean;
    onEngagementSession?: (signal: ArticleEngagementSignal) => void;
}

const NewsModal = ({ news, onClose, isBookmarked, onToggleBookmark, allNews = [], onArticleClick, onPrev, onNext, hasPrev, hasNext, onEngagementSession }: NewsModalProps) => {
    const [fullContent, setFullContent] = useState<string | null>(null);
    const [fullContentHtml, setFullContentHtml] = useState<string | null>(null);
    const [learnedProfile, setLearnedProfile] = useState<LearnedCleanerProfile | null>(null);
    const [fullImage, setFullImage] = useState<string | null>(null);
    const [scrapedPubDate, setScrapedPubDate] = useState<string | null>(null);
    const [touchStart, setTouchStart] = useState<number | null>(null);
    const [touchEnd, setTouchEnd] = useState<number | null>(null);
    const [fontSize, setFontSize] = useState(16);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const saved = (await getPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE)) ?? 16;
                if (!cancelled && Number.isFinite(Number(saved))) {
                    setFontSize(Math.min(28, Math.max(12, Number(saved))));
                }
            } catch (err) {
                console.error('Failed to load article font size preference:', err);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const handleFontSizeChange = async (delta: number) => {
        const nextSize = Math.min(28, Math.max(12, fontSize + delta));
        if (nextSize === fontSize) return;
        try {
            await setPreference(PREFERENCE_KEYS.NEWS_FONT_SIZE, nextSize);
            setFontSize(nextSize);
        } catch (err) {
            console.error('Failed to persist article font size:', err);
        }
    };
    const [scraped, setScraped] = useState(false);
    const [showShareCard, setShowShareCard] = useState(false);
    const [savedOffline, setSavedOffline] = useState(false);
    const [showRevisions, setShowRevisions] = useState(false);
    const [linkCopied, setLinkCopied] = useState(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Check offline status on mount
    useEffect(() => {
        let cancelled = false;
        const checkStatus = async () => {
            if (news.id) {
                try {
                    const saved = await isArticleSaved(news.id);
                    if (!cancelled) setSavedOffline(saved);
                } catch (err) {
                    console.error('Failed to check offline saved status:', err);
                }
            }
        };
        checkStatus();
        return () => {
            cancelled = true;
        };
    }, [news.id]);

    const toggleOffline = async () => {
        try {
            if (savedOffline) {
                await removeOfflineArticle(news.id);
                setSavedOffline(false);
            } else {
                setLoading(true);
                // Scrape full content if not already done, to ensure offline version is complete
                let articleToSave = { ...news };
                if (!scraped) {
                    const result = await scrapeArticle(link, sourceId, { expectedTitle: title });
                    if (result) {
                        const resultPlain = (result.content || result.contentHtml?.replace(/<[^>]+>/g, ' ') || '').trim();
                        if (isBodyRelevantToTitle(title, resultPlain)) {
                            articleToSave.contentHtml = result.contentHtml;
                            articleToSave.content = result.content || content;
                            articleToSave.image = result.image || image;
                        }
                    }
                }
                const saved = await saveForOffline(articleToSave);
                if (saved) setSavedOffline(true);
            }
        } catch (err) {
            console.error('Offline toggle failed:', err);
            alert('অফলাইন আর্টিকেল সংরক্ষণ/অপসারণ ব্যর্থ হয়েছে: ' + ((err as { message?: string } | null)?.message || 'অজানা ত্রুটি'));
        } finally {
            setLoading(false);
        }
    };



    const { title, link, pubDate, image, source, sourceColor, category, content, sourceId, sentiment } = news;

    const sentimentEmojis: Record<string, string> = {
        positive: '😊',
        neutral: '😐',
        negative: '😟'
    };

    // Lock body scroll when modal is open
    useEffect(() => {
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = '';
        };
    }, []);



    // Reset state and load full article (instant from SQLite cache if available, otherwise scrape with abort support)
    useEffect(() => {
        setFullContent(null);
        setFullContentHtml(null);
        setFullImage(null);
        setScrapedPubDate(null);
        setScraped(false);
        setLoading(false);
        setShowShareCard(false);
        setLinkCopied(false);
        const modalContent = document.querySelector('.modal-content');
        if (modalContent) modalContent.scrollTop = 0;

        const effectiveSourceId = sourceId || normalizeHostname(link) || null;
        const articleLearningKey = link || news.id || null;

        const hasRelevantInlineHtml = Boolean(
            news.contentHtml &&
            isBodyRelevantToTitle(
                title,
                news.contentHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
            )
        );

        if (hasRelevantInlineHtml && news.contentHtml) {
            let cancelled = false;
            setScraped(true);
            summarizeAndCacheFullArticle(news, news.contentHtml).catch(() => {});
            if (effectiveSourceId) {
                getLearnedCleanerProfile(effectiveSourceId)
                    .then((profile) => {
                        if (cancelled) return;
                        setLearnedProfile(profile);
                        if (articleLearningKey) {
                            const observations = createEmptyCleanerObservation();
                            cleanArticleDom(news.contentHtml!, {
                                title,
                                learnedProfile: profile,
                                observations,
                            });
                            recordCleanerObservations(effectiveSourceId, articleLearningKey, observations).catch(() => {});
                        }
                    })
                    .catch(() => {});
            }
            return () => {
                cancelled = true;
            };
        }
        if (!link) return;

        let cancelled = false;
        const controller = new AbortController();

        const loadFullArticle = async () => {
            setLoading(true);
            try {
                // Load self-learned per-source cleaner profile (0ms when cached)
                const profile = effectiveSourceId
                    ? await getLearnedCleanerProfile(effectiveSourceId).catch(() => null)
                    : null;
                if (!cancelled && profile) {
                    setLearnedProfile(profile);
                }

                // 1. Check SQLite cache first for previously scraped full content (instant 0ms)
                if (news.id) {
                    try {
                        const cached = await getArticleById(news.id);
                        if (!cancelled && cached?.contentHtml) {
                            const observations = effectiveSourceId && articleLearningKey
                                ? createEmptyCleanerObservation()
                                : null;
                            const cleanedCached = cleanArticleDom(cached.contentHtml, {
                                title,
                                learnedProfile: profile,
                                observations,
                            });
                            if (effectiveSourceId && articleLearningKey && observations) {
                                recordCleanerObservations(effectiveSourceId, articleLearningKey, observations).catch(() => {});
                            }
                            const plainCached = cleanedCached.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                            if (
                                plainCached.length >= 100 &&
                                !isFooterOrBoilerplate(plainCached, { learnedHashes: profile?.learnedHashes ?? null }) &&
                                isBodyRelevantToTitle(title, plainCached)
                            ) {
                                setFullContentHtml(cleanedCached);
                                if (cached.content && cached.content.length > (content?.length || 0)) {
                                    setFullContent(cached.content);
                                }
                                if (cached.image) {
                                    setFullImage(cached.image);
                                }
                                summarizeAndCacheFullArticle(news, plainCached).catch(() => {});
                                setScraped(true);
                                setLoading(false);
                                return;
                            }
                        }
                    } catch {
                        // Continue to live scrape if cache check fails
                    }
                }

                // 2. Scrape directly (Tauri native HTTP or concurrent proxy race)
                const result = await scrapeArticle(link, sourceId, {
                    signal: controller.signal,
                    expectedTitle: title,
                });
                if (cancelled) return;

                if (result) {
                    const resultPlain = (
                        result.content ||
                        (result.contentHtml ? result.contentHtml.replace(/<[^>]+>/g, ' ') : '')
                    ).replace(/\s+/g, ' ').trim();

                    if (!isBodyRelevantToTitle(title, resultPlain)) {
                        return;
                    }

                    let sanitizedHtml = null;
                    if (result.contentHtml) {
                        const sanitized = sanitizeArticleHtmlResult(result.contentHtml);
                        sanitizedHtml = sanitized.ok ? sanitized.html : null;
                        setFullContentHtml(result.contentHtml);
                        setFullContent(result.content || content);
                    } else if (result.content && result.content.length > (content?.length || 0)) {
                        setFullContent(result.content);
                    }

                    const resultImages = (result as { images?: Array<{ src?: string }> }).images;
                    const foundImage =
                        resultImages && resultImages.length > 0 && resultImages[0]?.src
                            ? resultImages[0].src
                            : result.image || null;
                    if (foundImage) {
                        setFullImage(foundImage);
                    }
                    if (result.publishedTime) {
                        setScrapedPubDate(result.publishedTime);
                    }

                    // 3. Persist sanitized full content back to SQLite so reopening is instant
                    if (news.id && (sanitizedHtml || result.content || result.publishedTime)) {
                        updateArticleFullContent(news.id, {
                            content: result.content || content,
                            contentHtml: sanitizedHtml,
                            image: foundImage,
                            pubDate: result.publishedTime ?? null,
                        }).catch(() => {});
                    }

                    // 4. Sync whole-article summary to SQLite summary_cache & live NewsCards
                    if (result.content || result.contentHtml) {
                        summarizeAndCacheFullArticle(news, result.content || result.contentHtml).catch(() => {});
                    }
                }
            } catch (err) {
                if (!cancelled && (err as { name?: string } | null)?.name !== 'AbortError') {
                    console.error('Failed to scrape article:', err);
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                    setScraped(true);
                }
            }
        };

        loadFullArticle();

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [link, news.id, news.contentHtml, sourceId, content]);

    const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget) {
            onClose();
        }
    };

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        };
    }, []);

    const handleCopyLink = async () => {
        if (!link) return;
        let copied = false;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(link);
                copied = true;
            }
        } catch {
            // Fall through to execCommand fallback
        }

        if (!copied) {
            try {
                const textarea = document.createElement('textarea');
                textarea.value = link;
                textarea.setAttribute('readonly', '');
                textarea.style.position = 'fixed';
                textarea.style.opacity = '0';
                document.body.appendChild(textarea);
                textarea.select();
                copied = document.execCommand('copy');
                document.body.removeChild(textarea);
            } catch {
                copied = false;
            }
        }

        if (copied) {
            setLinkCopied(true);
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
            copyTimerRef.current = setTimeout(() => setLinkCopied(false), 2200);
        }
    };

    const handleExternalLink = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        if (!link) return;

        const openInBrowser = () => {
            const a = document.createElement('a');
            a.href = link;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        };

        if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
            import('@tauri-apps/plugin-shell').then(({ open }) => {
                return open(link);
            }).catch((err) => {
                console.error('Failed to open link via Tauri:', err);
                openInBrowser();
            });
        } else {
            openInBrowser();
        }
    };

    // Swipe handlers
    const minSwipeDistance = 50;

    const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
        setTouchEnd(null);
        setTouchStart(e.targetTouches[0].clientX);
    };

    const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => setTouchEnd(e.targetTouches[0].clientX);

    const onTouchEnd = () => {
        if (!touchStart || !touchEnd) return;
        const distance = touchStart - touchEnd;
        const isLeftSwipe = distance > minSwipeDistance;
        const isRightSwipe = distance < -minSwipeDistance;

        if (isLeftSwipe && hasNext) onNext?.();
        if (isRightSwipe && hasPrev) onPrev?.();
    };

    // Focus management & Escape handling (ArrowLeft/ArrowRight navigation is owned solely by App.jsx)
    const modalContentRef = useRef<HTMLDivElement>(null);
    useModalFocusTrap(true, modalContentRef, onClose);





    const displayImage = fullImage || image || '/placeholder-news.jpg';
    const displayContent = fullContent || content;

    const expectedReadMs = useMemo(() => {
        const rt = estimateReadingTime(displayContent || title);
        return Math.max(15_000, Math.min(180_000, (rt.minutes || 1) * 60_000));
    }, [displayContent, title]);

    useArticleEngagementTracker({
        article: news,
        scrollContainerRef: modalContentRef,
        expectedReadMs,
        isLoading: loading,
        isBookmarked,
        savedOffline,
        onSessionComplete: onEngagementSession,
    });

    const formatTextToParagraphs = (text: string): string[] => formatPlainTextForReadability(text);

    // Prepare news object with full image & scraped content for ShareCard (memoized so ShareCard effects stay stable)
    const newsWithImage = useMemo(
        () => ({
            ...news,
            image: displayImage,
            content: displayContent || news.content,
            contentHtml: fullContentHtml || news.contentHtml
        }),
        [news, displayImage, displayContent, fullContentHtml]
    );

    const descriptionStyle = { fontSize: fontSize + 'px', lineHeight: 1.9 };
    const safeInlineContentHtml = useMemo(() => {
        if (!news.contentHtml) return null;
        const plain = news.contentHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        return isBodyRelevantToTitle(title, plain) ? news.contentHtml : null;
    }, [news.contentHtml, title]);
    const displayContentHtml = fullContentHtml || safeInlineContentHtml || null;
    const articleBodyRef = useRef<HTMLDivElement>(null);

    const sanitizedMainResult = useMemo(() => {
        const result = sanitizeArticleHtmlResult(displayContentHtml);
        if (!result.ok || !result.html) return result;
        const cleaned = cleanArticleDom(result.html, { title, learnedProfile });
        const formatted = formatArticleHtmlForReadability(cleaned);
        return { ...result, html: formatted };
    }, [displayContentHtml, title, learnedProfile]);

    // Hide broken in-article images (and their enclosing <figure>/<figcaption>) if a remote photo fails to load
    useEffect(() => {
        const container = articleBodyRef.current;
        if (!container) return;

        const handleImgError = (event: Event) => {
            const target = event.target as HTMLElement | null;
            if (!target || target.tagName !== 'IMG') return;
            const figure = target.closest('figure');
            if (figure && container.contains(figure)) {
                figure.style.display = 'none';
            } else {
                target.style.display = 'none';
            }
        };

        container.addEventListener('error', handleImgError, true);
        return () => {
            container.removeEventListener('error', handleImgError, true);
        };
    }, [sanitizedMainResult.html, showRevisions]);

    const sanitizedRevisions = useMemo(
        () =>
            (news.revisions || []).map((rev) => ({
                ...rev,
                sanitizedResult: sanitizeArticleHtmlResult(rev?.content || '')
            })),
        [news.revisions]
    );

    const currentRevisionSource = fullContentHtml || news.contentHtml || news.content || '';
    const sanitizedCurrentRevisionResult = useMemo(
        () => sanitizeArticleHtmlResult(currentRevisionSource),
        [currentRevisionSource]
    );

    return (
        <>
            <div
                className="modal-backdrop"
                onClick={handleBackdropClick}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
            >
                {hasPrev && (
                    <button className="nav-btn prev" onClick={onPrev} title="আগের খবর">
                        <ChevronLeft size={32} />
                    </button>
                )}

                {hasNext && (
                    <button className="nav-btn next" onClick={onNext} title="পরবর্তী খবর">
                        <ChevronRight size={32} />
                    </button>
                )}

                <div
                    ref={modalContentRef}
                    className="modal-content"
                    role="dialog"
                    aria-modal="true"
                    aria-label={title}
                    tabIndex={-1}
                >
                    <button type="button" className="modal-close" onClick={onClose} aria-label="সংবাদ বন্ধ করুন">
                        <X size={24} />
                    </button>

                    {displayImage && (
                        <div className="modal-image">
                            <img
                                src={displayImage}
                                alt={title}
                                onError={(e) => {
                                    const img = e.currentTarget;
                                    if (img.src !== window.location.origin + '/placeholder-news.jpg') {
                                        img.src = '/placeholder-news.jpg';
                                    } else {
                                        img.style.display = 'none';
                                    }
                                }}
                            />
                        </div>
                    )}

                    <div className="modal-body">
                        <div className="modal-meta">
                            <span className="modal-source" style={{ backgroundColor: sourceColor }}>
                                {source}
                            </span>

                            <span className="modal-category">{category}</span>
                            {sentiment && (
                                <span className={`modal-sentiment ${sentiment}`} title={`Sentiment: ${sentiment}`}>
                                    {sentimentEmojis[sentiment]}
                                </span>
                            )}
                            {(news.showCoverageBadge ?? ((news.coverageCount ?? 0) > 1)) && (news.coverageCount ?? 0) > 1 && (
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
                            <div className="font-controls">
                                <button className="font-btn" onClick={() => handleFontSizeChange(-1)} title="ছোট টেক্সট">
                                    <Minus size={14} />
                                </button>
                                <button className="font-btn" onClick={() => handleFontSizeChange(1)} title="বড় টেক্সট">
                                    <Plus size={14} />
                                </button>
                            </div>
                            <span className="modal-date">
                                <Clock size={14} />
                                {formatPublicationDate(
                                    scrapedPubDate || pubDate,
                                    scrapedPubDate ? false : news.isDateUnknown,
                                    news.cachedAt ?? news.fetchedAt ?? Date.now()
                                )}
                            </span>
                            {(() => {
                                const rt = estimateReadingTime(displayContent || content || title);
                                return rt.label ? <span className="modal-reading-time">📖 {rt.label}</span> : null;
                            })()}
                        </div>

                        <h2 className="modal-title">{title}</h2>

                        {loading ? (
                            <div className="modal-loading">
                                <Loader size={24} className="spin" />
                                <span>সম্পূর্ণ খবর লোড হচ্ছে...</span>
                            </div>
                        ) : (
                            <div className="modal-description" style={descriptionStyle}>
                                {/* Article Content */}
                                {!showRevisions ? (
                                    <div ref={articleBodyRef} className="modal-article-body" style={{ fontSize: `${fontSize}px` }}>
                                        {displayContentHtml ? (
                                            sanitizedMainResult.ok && sanitizedMainResult.html ? (
                                                <div dangerouslySetInnerHTML={{ __html: sanitizedMainResult.html }} />
                                            ) : !sanitizedMainResult.ok ? (
                                                <div className="modal-sanitization-error" role="alert">
                                                    <p>সংবাদের ফরম্যাট করা অংশ নিরাপদভাবে প্রদর্শন করা যায়নি।</p>
                                                    {formatTextToParagraphs(displayContent).map((paragraph, index) => (
                                                        paragraph && <p key={index}>{paragraph}</p>
                                                    ))}
                                                </div>
                                            ) : (
                                                formatTextToParagraphs(displayContent).map((paragraph, index) => (
                                                    paragraph && <p key={index}>{paragraph}</p>
                                                ))
                                            )
                                        ) : (
                                            formatTextToParagraphs(displayContent).map((paragraph, index) => (
                                                paragraph && <p key={index}>{paragraph}</p>
                                            ))
                                        )}
                                    </div>
                                ) : (
                                    <div className="revisions-view fade-in">
                                        <h3>সংবাদের ইতিহাস</h3>
                                        {sanitizedRevisions.map((rev, i) => (
                                            <div key={i} className="revision-item">
                                                <div className="rev-header">
                                                    <span className="rev-date">{new Date(rev.updatedAt).toLocaleString('bn-BD')}</span>
                                                    <span className="rev-label">সংস্করণ #{sanitizedRevisions.length - i}</span>
                                                </div>
                                                <h4 className="rev-title">{rev.title}</h4>
                                                {rev.sanitizedResult.ok ? (
                                                    <div className="rev-body" dangerouslySetInnerHTML={{ __html: rev.sanitizedResult.html }} />
                                                ) : (
                                                    <div className="rev-body" role="alert">
                                                        পূর্ববর্তী সংস্করণের কন্টেন্ট নিরাপদভাবে প্রদর্শন করা যায়নি।
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                        <div className="revision-item current">
                                            <div className="rev-header">
                                                <span className="rev-date">বর্তমান সংস্করণ</span>
                                            </div>
                                            <h4 className="rev-title">{news.title}</h4>
                                            {sanitizedCurrentRevisionResult.ok ? (
                                                <div className="rev-body" dangerouslySetInnerHTML={{ __html: sanitizedCurrentRevisionResult.html }} />
                                            ) : (
                                                <div className="rev-body" role="alert">
                                                    বর্তমান সংস্করণের কন্টেন্ট নিরাপদভাবে প্রদর্শন করা যায়নি।
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="modal-actions">
                            <button
                                type="button"
                                className={`modal-action-btn ${isBookmarked ? 'is-bookmarked' : ''}`}
                                onClick={onToggleBookmark}
                                title={isBookmarked ? "বুকমার্ক সরান" : "বুকমার্ক করুন"}
                            >
                                <Bookmark size={16} strokeWidth={2} fill={isBookmarked ? "currentColor" : "none"} />
                                <span>{isBookmarked ? 'সংরক্ষিত' : 'সংরক্ষণ'}</span>
                            </button>

                            {(news.revisions?.length ?? 0) > 0 && (
                                <button
                                    type="button"
                                    className={`modal-action-btn ${showRevisions ? 'is-revisions-active' : ''}`}
                                    onClick={() => setShowRevisions(!showRevisions)}
                                    title="পূর্ববর্তী সংস্করণগুলো দেখুন"
                                >
                                    <History size={16} strokeWidth={2} />
                                    <span>পূর্বের ভার্সন ({news.revisions?.length ?? 0})</span>
                                </button>
                            )}

                            <button
                                type="button"
                                className={`modal-action-btn ${savedOffline ? 'is-offline-saved' : ''}`}
                                onClick={toggleOffline}
                                title={savedOffline ? "অফলাইন থেকে সরান" : "অফলাইনে সেভ করুন"}
                            >
                                {savedOffline ? <WifiOff size={16} strokeWidth={2} /> : <Wifi size={16} strokeWidth={2} />}
                                <span>{savedOffline ? 'অফলাইনে আছে' : 'অফলাইন সেভ'}</span>
                            </button>

                            <button
                                type="button"
                                className="modal-action-btn modal-action-photo"
                                onClick={() => setShowShareCard(true)}
                            >
                                <Image size={16} strokeWidth={2} />
                                <span>ফটো কার্ড</span>
                            </button>

                            <button
                                type="button"
                                className={`modal-action-btn ${linkCopied ? 'is-link-copied' : ''}`}
                                onClick={handleCopyLink}
                                title={linkCopied ? 'লিংক কপি হয়েছে' : 'সংবাদের লিংক কপি করুন'}
                            >
                                {linkCopied ? <Check size={16} strokeWidth={2} /> : <Link2 size={16} strokeWidth={2} />}
                                <span>{linkCopied ? 'কপি হয়েছে' : 'লিংক কপি'}</span>
                            </button>

                            <button
                                type="button"
                                className="modal-action-btn modal-action-primary"
                                onClick={handleExternalLink}
                            >
                                <ExternalLink size={16} strokeWidth={2} />
                                <span>মূল সাইট</span>
                            </button>
                        </div>

                        <RelatedNews
                            currentNews={news}
                            allNews={allNews}
                            onArticleClick={onArticleClick || ((item) => console.log('Follow item:', item))}
                        />
                    </div>
                </div>
            </div>

            {showShareCard && (
                <LazyFeatureBoundary onClose={() => setShowShareCard(false)} loadingLabel="ফটো কার্ড লোড হচ্ছে...">
                    <ShareCard news={newsWithImage} onClose={() => setShowShareCard(false)} />
                </LazyFeatureBoundary>
            )}
        </>
    );
};

export default NewsModal;
