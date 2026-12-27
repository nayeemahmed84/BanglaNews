import React, { useState, useEffect, useMemo, useRef, lazy } from 'react';
import { X, ExternalLink, Clock, Link2, Check, Loader, Image, Plus, Minus, Bookmark, ChevronLeft, ChevronRight, History, RotateCcw, Wifi, WifiOff, ShieldCheck, Copy, Eraser, Globe, Undo2, Sparkles, Send, Languages, ListChecks, BookOpen, GitBranch } from 'lucide-react';
import {
    askArticleQuestion,
    translateArticleLocally,
    type ArticleQaResponse,
    type TranslatedArticlePayload,
} from '../services/localAi/aiFeatures';
import {
    buildStorylineTimeline,
    explainArticleBackground,
    extractArticleKeyFacts,
    type ArticleKeyFactsPayload,
    type BackgroundContextPayload,
    type StorylineTimelinePayload,
} from '../services/localAi/intelligenceFeatures';
import { scrapeArticle, scrapeArticleWithVerification, cleanArticleDom, isFooterOrBoilerplate, isBodyRelevantToTitle, hasMultipleArticleBlocks } from '../services/articleScraper';
import { wasHostChallengeDetected } from '../services/scraperHttp';
import { isTauriDesktop } from '../services/webviewScraper';
import {
    formatArticleHtmlForReadability,
    formatPlainTextForReadability,
    createEmptyCleanerObservation,
    type LearnedCleanerProfile,
} from '../utils/articleCleaner';
import { deduplicateArticleImages } from '../utils/articleImageDedup';
import {
    getLearnedCleanerProfile,
    recordCleanerObservations,
    addUserCleanerPattern,
    removeUserCleanerPattern,
    GLOBAL_CLEANER_SOURCE_ID,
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
    const [needsVerification, setNeedsVerification] = useState(false);
    const [verifying, setVerifying] = useState(false);
    const [verifyError, setVerifyError] = useState<string | null>(null);
    const [showShareCard, setShowShareCard] = useState(false);
    const [savedOffline, setSavedOffline] = useState(false);
    const [showRevisions, setShowRevisions] = useState(false);
    const [linkCopied, setLinkCopied] = useState(false);
    const [showAiQa, setShowAiQa] = useState(false);
    const [qaInput, setQaInput] = useState('');
    const [qaExcerpt, setQaExcerpt] = useState<string | null>(null);
    const [qaLoading, setQaLoading] = useState(false);
    const [qaStreamText, setQaStreamText] = useState('');
    const [qaHistory, setQaHistory] = useState<Array<{ question: string; response: ArticleQaResponse }>>([]);
    const [translation, setTranslation] = useState<TranslatedArticlePayload | null>(null);
    const [translationError, setTranslationError] = useState<string | null>(null);
    const [translationLoading, setTranslationLoading] = useState(false);
    const [showTranslated, setShowTranslated] = useState(false);
    const [keyFacts, setKeyFacts] = useState<ArticleKeyFactsPayload | null>(null);
    const [keyFactsLoading, setKeyFactsLoading] = useState(false);
    const [showKeyFacts, setShowKeyFacts] = useState(false);
    const [backgroundCtx, setBackgroundCtx] = useState<BackgroundContextPayload | null>(null);
    const [backgroundLoading, setBackgroundLoading] = useState(false);
    const [showBackground, setShowBackground] = useState(false);
    const [storyline, setStoryline] = useState<StorylineTimelinePayload | null>(null);
    const [storylineLoading, setStorylineLoading] = useState(false);
    const [showStoryline, setShowStoryline] = useState(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [contextMenu, setContextMenu] = useState<{
        x: number;
        y: number;
        selectedText: string;
    } | null>(null);
    const [cleanerToast, setCleanerToast] = useState<{
        text: string;
        targetSourceId: string;
        isGlobal: boolean;
    } | null>(null);
    const cleanerToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const contextMenuRef = useRef<HTMLDivElement | null>(null);

    // Check offline status on mount & reset per-article AI state
    useEffect(() => {
        setShowAiQa(false);
        setQaInput('');
        setQaExcerpt(null);
        setQaStreamText('');
        setQaHistory([]);
        setTranslation(null);
        setTranslationError(null);
        setShowTranslated(false);
        setKeyFacts(null);
        setShowKeyFacts(false);
        setBackgroundCtx(null);
        setShowBackground(false);
        setStoryline(null);
        setShowStoryline(false);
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
                        if (
                            !hasMultipleArticleBlocks(result.contentHtml) &&
                            isBodyRelevantToTitle(title, resultPlain)
                        ) {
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
    const effectiveSourceId = useMemo(
        () => sourceId || normalizeHostname(link) || null,
        [sourceId, link]
    );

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
        setNeedsVerification(false);
        setVerifying(false);
        setVerifyError(null);
        setLoading(false);
        setShowShareCard(false);
        setLinkCopied(false);
        setContextMenu(null);
        const modalContent = document.querySelector('.modal-content');
        if (modalContent) modalContent.scrollTop = 0;

        const articleLearningKey = link || news.id || null;

        const hasRelevantInlineHtml = Boolean(
            news.contentHtml &&
            !hasMultipleArticleBlocks(news.contentHtml) &&
            isBodyRelevantToTitle(
                title,
                news.contentHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
            )
        );

        if (hasRelevantInlineHtml && news.contentHtml) {
            let cancelled = false;
            setScraped(true);
            summarizeAndCacheFullArticle(news, news.contentHtml).catch(() => {});
            getLearnedCleanerProfile(effectiveSourceId)
                .then((profile) => {
                    if (cancelled) return;
                    setLearnedProfile(profile);
                    if (effectiveSourceId && articleLearningKey) {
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
            return () => {
                cancelled = true;
            };
        }
        if (!link) {
            let cancelled = false;
            getLearnedCleanerProfile(effectiveSourceId)
                .then((profile) => {
                    if (!cancelled) setLearnedProfile(profile);
                })
                .catch(() => {});
            return () => {
                cancelled = true;
            };
        }

        let cancelled = false;
        const controller = new AbortController();

        const loadFullArticle = async () => {
            setLoading(true);
            try {
                // Load self-learned per-source + global user cleaner profile (0ms when cached)
                const profile = await getLearnedCleanerProfile(effectiveSourceId).catch(() => null);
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
                                !hasMultipleArticleBlocks(cleanedCached) &&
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

                    if (
                        hasMultipleArticleBlocks(result.contentHtml) ||
                        !isBodyRelevantToTitle(title, resultPlain)
                    ) {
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
                    setNeedsVerification(false);
                } else if (isTauriDesktop() && link && wasHostChallengeDetected(link)) {
                    setNeedsVerification(true);
                }
            } catch (err) {
                if (!cancelled && (err as { name?: string } | null)?.name !== 'AbortError') {
                    console.error('Failed to scrape article:', err);
                    if (isTauriDesktop() && link && wasHostChallengeDetected(link)) {
                        setNeedsVerification(true);
                    }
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
    }, [link, news.id, news.contentHtml, sourceId, content, title]);

    const handleVerifyAndLoad = async () => {
        if (!link || verifying) return;
        setVerifying(true);
        setVerifyError(null);
        try {
            const res = await scrapeArticleWithVerification(link, sourceId, {
                expectedTitle: title,
            });
            if (res.article) {
                const result = res.article;
                const resultPlain = (
                    result.content ||
                    (result.contentHtml ? result.contentHtml.replace(/<[^>]+>/g, ' ') : '')
                ).replace(/\s+/g, ' ').trim();
                if (
                    hasMultipleArticleBlocks(result.contentHtml) ||
                    !isBodyRelevantToTitle(title, resultPlain)
                ) {
                    setVerifyError('এই পেজ থেকে শিরোনামের সাথে মিল থাকা মূল সংবাদ বের করা যায়নি।');
                    return;
                }
                let sanitizedHtml: string | null = null;
                if (result.contentHtml) {
                    const sanitized = sanitizeArticleHtmlResult(result.contentHtml);
                    sanitizedHtml = sanitized.ok ? sanitized.html : null;
                    setFullContentHtml(result.contentHtml);
                    setFullContent(result.content || content);
                } else if (result.content) {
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

                if (news.id && (sanitizedHtml || result.content || result.publishedTime)) {
                    updateArticleFullContent(news.id, {
                        content: result.content || content,
                        contentHtml: sanitizedHtml,
                        image: foundImage,
                        pubDate: result.publishedTime ?? null,
                    }).catch(() => {});
                }
                if (result.content || result.contentHtml) {
                    summarizeAndCacheFullArticle(news, result.content || result.contentHtml).catch(() => {});
                }
                setNeedsVerification(false);
                setVerifyError(null);
            } else if (res.error) {
                setVerifyError(res.error);
            }
        } catch (err) {
            if ((err as { name?: string } | null)?.name !== 'AbortError') {
                setVerifyError('যাচাইকরণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।');
            }
        } finally {
            setVerifying(false);
        }
    };

    const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget) {
            onClose();
        }
    };

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
            if (cleanerToastTimerRef.current) clearTimeout(cleanerToastTimerRef.current);
        };
    }, []);

    // Dismiss custom highlight context menu on outside click, Escape, scroll, or resize
    useEffect(() => {
        if (!contextMenu) return;

        const handlePointerDown = (event: MouseEvent) => {
            if (contextMenuRef.current && contextMenuRef.current.contains(event.target as Node)) {
                return;
            }
            setContextMenu(null);
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                setContextMenu(null);
            }
        };

        const handleDismiss = () => setContextMenu(null);
        const modalEl = modalContentRef.current;

        document.addEventListener('mousedown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown, true);
        window.addEventListener('resize', handleDismiss);
        modalEl?.addEventListener('scroll', handleDismiss, { passive: true });

        return () => {
            document.removeEventListener('mousedown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown, true);
            window.removeEventListener('resize', handleDismiss);
            modalEl?.removeEventListener('scroll', handleDismiss);
        };
    }, [contextMenu]);

    const handleArticleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
        const selection = window.getSelection();
        const rawSelected = selection ? selection.toString().trim() : '';
        if (!rawSelected || rawSelected.length > 500) {
            setContextMenu(null);
            return;
        }
        if (
            articleBodyRef.current &&
            selection &&
            selection.anchorNode &&
            !articleBodyRef.current.contains(selection.anchorNode)
        ) {
            setContextMenu(null);
            return;
        }

        e.preventDefault();
        e.stopPropagation();

        const menuWidth = 290;
        const menuHeight = 200;
        const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
        const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
        setContextMenu({ x, y, selectedText: rawSelected });
    };

    const handleCopySelectedText = async () => {
        if (!contextMenu?.selectedText) return;
        const textToCopy = contextMenu.selectedText;
        setContextMenu(null);
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(textToCopy);
                return;
            }
        } catch {
            // Fall through to execCommand fallback
        }
        try {
            const textarea = document.createElement('textarea');
            textarea.value = textToCopy;
            textarea.setAttribute('readonly', '');
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            document.body.removeChild(textarea);
        } catch {
            // Ignore clipboard errors
        }
    };

    const handleAddToCleanerDatabase = async (global: boolean) => {
        if (!contextMenu?.selectedText) return;
        const selectedText = contextMenu.selectedText;
        setContextMenu(null);
        window.getSelection()?.removeAllRanges();

        const res = await addUserCleanerPattern(effectiveSourceId, selectedText, { global });
        if (!res.ok) return;

        const refreshed = await getLearnedCleanerProfile(effectiveSourceId).catch(() => null);
        if (refreshed) {
            setLearnedProfile({
                learnedHashes: new Set(refreshed.learnedHashes),
                learnedSelectors: new Set(refreshed.learnedSelectors),
                learnedMediaUrls: new Set(refreshed.learnedMediaUrls),
                learnedPrefixes: new Set(refreshed.learnedPrefixes),
                learnedSuffixes: new Set(refreshed.learnedSuffixes),
                learnedLeadingSymbols: new Set(refreshed.learnedLeadingSymbols),
                userNoisePatterns: new Set(refreshed.userNoisePatterns),
            });
        }

        setCleanerToast({
            text: res.normalized,
            targetSourceId: res.targetSourceId,
            isGlobal: res.targetSourceId === GLOBAL_CLEANER_SOURCE_ID,
        });
        if (cleanerToastTimerRef.current) clearTimeout(cleanerToastTimerRef.current);
        cleanerToastTimerRef.current = setTimeout(() => setCleanerToast(null), 6500);
    };

    const handleUndoCleanerPattern = async () => {
        if (!cleanerToast) return;
        const { targetSourceId, text } = cleanerToast;
        setCleanerToast(null);
        if (cleanerToastTimerRef.current) {
            clearTimeout(cleanerToastTimerRef.current);
            cleanerToastTimerRef.current = null;
        }

        await removeUserCleanerPattern(targetSourceId, text);
        const refreshed = await getLearnedCleanerProfile(effectiveSourceId).catch(() => null);
        if (refreshed) {
            setLearnedProfile({
                learnedHashes: new Set(refreshed.learnedHashes),
                learnedSelectors: new Set(refreshed.learnedSelectors),
                learnedMediaUrls: new Set(refreshed.learnedMediaUrls),
                learnedPrefixes: new Set(refreshed.learnedPrefixes),
                learnedSuffixes: new Set(refreshed.learnedSuffixes),
                learnedLeadingSymbols: new Set(refreshed.learnedLeadingSymbols),
                userNoisePatterns: new Set(refreshed.userNoisePatterns),
            });
        }
    };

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





    const rawHeroImage = fullImage || image || '';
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

    const formatTextToParagraphs = (text: string): string[] =>
        formatPlainTextForReadability(text, {
            learnedHashes: learnedProfile?.learnedHashes ?? null,
            userNoisePatterns: learnedProfile?.userNoisePatterns ?? null,
        });

    const descriptionStyle = { fontSize: fontSize + 'px', lineHeight: 1.9 };
    const safeInlineContentHtml = useMemo(() => {
        if (!news.contentHtml || hasMultipleArticleBlocks(news.contentHtml)) return null;
        const plain = news.contentHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        return isBodyRelevantToTitle(title, plain) ? news.contentHtml : null;
    }, [news.contentHtml, title]);
    const displayContentHtml = fullContentHtml || safeInlineContentHtml || null;
    const articleBodyRef = useRef<HTMLDivElement>(null);

    const articleProcessing = useMemo(() => {
        const result = sanitizeArticleHtmlResult(displayContentHtml);
        if (!result.ok || !result.html) {
            return { result, preferredHeroImage: null as string | null };
        }
        const cleaned = cleanArticleDom(result.html, { title, learnedProfile });
        const deduped = deduplicateArticleImages(cleaned, rawHeroImage || null, {
            sourceId: effectiveSourceId,
            articleUrl: link,
            preferCleanBodyLead: true,
        });
        const formatted = formatArticleHtmlForReadability(deduped.html);
        return {
            result: { ...result, html: formatted },
            preferredHeroImage: deduped.leadImage,
        };
    }, [displayContentHtml, title, learnedProfile, rawHeroImage, effectiveSourceId, link]);

    const sanitizedMainResult = articleProcessing.result;
    const displayImage = articleProcessing.preferredHeroImage || rawHeroImage || '/placeholder-news.jpg';
    const fallbackHeroImage =
        articleProcessing.preferredHeroImage && rawHeroImage && articleProcessing.preferredHeroImage !== rawHeroImage
            ? rawHeroImage
            : '/placeholder-news.jpg';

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

    const handleAskArticle = async (questionText: string, excerptOverride?: string) => {
        const q = questionText.trim();
        if (!q || qaLoading) return;
        setShowAiQa(true);
        setQaLoading(true);
        setQaStreamText('');
        const excerptToUse = excerptOverride ?? qaExcerpt ?? undefined;
        try {
            const bodySource = fullContent || news.content || news.shortContent || news.summary || '';
            const response = await askArticleQuestion(
                { id: news.id || news.link, title: news.title || '', content: bodySource, source: news.source },
                q,
                excerptToUse,
                { onToken: (_delta, full) => setQaStreamText(full) }
            );
            setQaHistory((prev) => [...prev, { question: q, response }]);
            setQaInput('');
            setQaExcerpt(null);
            setQaStreamText('');
        } finally {
            setQaLoading(false);
        }
    };

    const handleToggleTranslate = async () => {
        if (showTranslated) {
            setShowTranslated(false);
            return;
        }
        setShowTranslated(true);
        if (translation || translationLoading) return;
        setTranslationLoading(true);
        setTranslationError(null);
        try {
            const bodySource = fullContent || news.content || news.shortContent || news.summary || '';
            const res = await translateArticleLocally(news.id || news.link, news.title || '', bodySource);
            if ('error' in res) {
                setTranslationError(res.error);
            } else {
                setTranslation(res);
            }
        } finally {
            setTranslationLoading(false);
        }
    };

    const handleToggleKeyFacts = async () => {
        if (showKeyFacts) {
            setShowKeyFacts(false);
            return;
        }
        setShowKeyFacts(true);
        if (keyFacts || keyFactsLoading) return;
        setKeyFactsLoading(true);
        try {
            const bodySource = fullContent || news.content || news.shortContent || news.summary || '';
            const res = await extractArticleKeyFacts({ ...news, content: bodySource });
            setKeyFacts(res);
        } finally {
            setKeyFactsLoading(false);
        }
    };

    const handleToggleBackground = async () => {
        if (showBackground) {
            setShowBackground(false);
            return;
        }
        setShowBackground(true);
        if (backgroundCtx || backgroundLoading) return;
        setBackgroundLoading(true);
        try {
            const bodySource = fullContent || news.content || news.shortContent || news.summary || '';
            const res = await explainArticleBackground({ ...news, content: bodySource });
            setBackgroundCtx(res);
        } finally {
            setBackgroundLoading(false);
        }
    };

    const handleToggleStoryline = async () => {
        if (showStoryline) {
            setShowStoryline(false);
            return;
        }
        setShowStoryline(true);
        if (storyline || storylineLoading) return;
        setStorylineLoading(true);
        try {
            const res = await buildStorylineTimeline(news, allNews || []);
            setStoryline(res);
        } finally {
            setStorylineLoading(false);
        }
    };

    const handleExplainSelectedText = () => {
        if (!contextMenu?.selectedText) return;
        const selected = contextMenu.selectedText;
        setContextMenu(null);
        setQaExcerpt(selected);
        void handleAskArticle('নির্বাচিত অংশটি সহজ বাংলায় ব্যাখ্যা করুন।', selected);
    };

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
                                    const fallbackAbs = new URL(fallbackHeroImage, window.location.origin).href;
                                    const placeholderAbs = new URL('/placeholder-news.jpg', window.location.origin).href;
                                    if (fallbackAbs !== placeholderAbs && img.src !== fallbackAbs) {
                                        img.src = fallbackHeroImage;
                                    } else if (img.src !== placeholderAbs) {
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

                        {!loading &&
                            isTauriDesktop() &&
                            link &&
                            !fullContentHtml &&
                            (needsVerification || (scraped && (displayContent || '').trim().length < 280)) && (
                                <div className="modal-verify-banner" role="status">
                                    <div className="modal-verify-info">
                                        <ShieldCheck size={20} className="modal-verify-icon" />
                                        <div>
                                            <strong>
                                                {needsVerification
                                                    ? 'Cloudflare যাচাইকরণ প্রয়োজন'
                                                    : 'সম্পূর্ণ সংবাদ লোড হয়নি'}
                                            </strong>
                                            <p>
                                                {verifying
                                                    ? 'যাচাইকরণ উইন্ডো খোলা হয়েছে — যাচাই সম্পন্ন হলে খবর স্বয়ংক্রিয়ভাবে লোড হবে...'
                                                    : needsVerification
                                                      ? 'এই সাইটটি মানব যাচাইকরণ (Verify you are human) চাইছে। যাচাই করলে এই সাইটের পরবর্তী খবরগুলোও স্বয়ংক্রিয়ভাবে লোড হবে।'
                                                      : 'সাইটটি সরাসরি কন্টেন্ট আটকে দিয়ে থাকতে পারে। যাচাই করে সম্পূর্ণ খবর লোড করতে পারেন।'}
                                            </p>
                                            {verifyError && <p className="modal-verify-error">{verifyError}</p>}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        className="modal-verify-btn"
                                        onClick={handleVerifyAndLoad}
                                        disabled={verifying}
                                    >
                                        {verifying ? (
                                            <>
                                                <Loader size={15} className="spin" />
                                                <span>অপেক্ষা করা হচ্ছে...</span>
                                            </>
                                        ) : (
                                            <>
                                                <ShieldCheck size={15} />
                                                <span>যাচাই করে লোড করুন</span>
                                            </>
                                        )}
                                    </button>
                                </div>
                            )}

                        {loading ? (
                            <div className="modal-loading">
                                <Loader size={24} className="spin" />
                                <span>সম্পূর্ণ খবর লোড হচ্ছে...</span>
                            </div>
                        ) : (
                            <div className="modal-description" style={descriptionStyle}>
                                {/* Article Content */}
                                {!showRevisions ? (
                                    <div
                                        ref={articleBodyRef}
                                        className="modal-article-body"
                                        style={{ fontSize: `${fontSize}px` }}
                                        onContextMenu={handleArticleContextMenu}
                                    >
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

                        {showTranslated && (
                            <section className="modal-ai-qa-panel fade-in" aria-label="লোকাল অনুবাদ">
                                <div className="modal-ai-qa-head">
                                    <span className="modal-ai-qa-title">
                                        <Languages size={15} />
                                        অনুবাদ {translation?.provider ? `(${translation.provider})` : ''}
                                    </span>
                                    <button type="button" className="modal-ai-notice-close" onClick={() => setShowTranslated(false)} aria-label="অনুবাদ বন্ধ করুন">
                                        <X size={15} />
                                    </button>
                                </div>
                                {translationLoading ? (
                                    <p style={{ margin: 0, fontSize: '0.9rem' }}>অনুবাদ তৈরি হচ্ছে...</p>
                                ) : translationError ? (
                                    <p role="alert" style={{ margin: 0, fontSize: '0.88rem' }}>{translationError}</p>
                                ) : translation ? (
                                    <div style={{ fontSize: `${fontSize}px`, lineHeight: 1.7 }}>
                                        <h3 style={{ margin: '0 0 10px' }}>{translation.translatedTitle}</h3>
                                        {translation.translatedParagraphs.map((p, idx) => (
                                            <p key={idx} style={{ margin: '0 0 10px' }}>{p}</p>
                                        ))}
                                    </div>
                                ) : null}
                            </section>
                        )}

                        {showKeyFacts && (
                            <section className="modal-ai-qa-panel fade-in" aria-label="মূল তথ্য ও সংখ্যা">
                                <div className="modal-ai-qa-head">
                                    <span className="modal-ai-qa-title">
                                        <ListChecks size={15} />
                                        মূল তথ্য ও পরিসংখ্যান {keyFacts?.provider ? `(${keyFacts.provider})` : ''}
                                    </span>
                                    <button type="button" className="modal-ai-notice-close" onClick={() => setShowKeyFacts(false)} aria-label="মূল তথ্য বন্ধ করুন">
                                        <X size={15} />
                                    </button>
                                </div>
                                {keyFactsLoading ? (
                                    <p style={{ margin: 0, fontSize: '0.9rem' }}>মূল তথ্য বের করা হচ্ছে...</p>
                                ) : keyFacts ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.88rem' }}>
                                        {keyFacts.what && <p style={{ margin: 0 }}><strong>মূল ঘটনা:</strong> {keyFacts.what}</p>}
                                        {keyFacts.who.length > 0 && <p style={{ margin: 0 }}><strong>সংশ্লিষ্ট:</strong> {keyFacts.who.join(', ')}</p>}
                                        {keyFacts.where.length > 0 && <p style={{ margin: 0 }}><strong>স্থান:</strong> {keyFacts.where.join(', ')}</p>}
                                        {keyFacts.when && <p style={{ margin: 0 }}><strong>সময়:</strong> {keyFacts.when}</p>}
                                        {keyFacts.numbers.length > 0 && <p style={{ margin: 0 }}><strong>সংখ্যা/পরিসংখ্যান:</strong> {keyFacts.numbers.join(' · ')}</p>}
                                        {keyFacts.pullQuote && <blockquote style={{ margin: '4px 0', paddingLeft: 10, borderLeft: '3px solid var(--primary)', fontStyle: 'italic' }}>“{keyFacts.pullQuote}”</blockquote>}
                                        {keyFacts.factVsOpinion && <p style={{ margin: 0, opacity: 0.85 }}><strong>ধরন:</strong> {keyFacts.factVsOpinion}</p>}
                                    </div>
                                ) : null}
                            </section>
                        )}

                        {showBackground && (
                            <section className="modal-ai-qa-panel fade-in" aria-label="প্রেক্ষাপট ও শব্দকোষ">
                                <div className="modal-ai-qa-head">
                                    <span className="modal-ai-qa-title">
                                        <BookOpen size={15} />
                                        প্রেক্ষাপট ও শব্দকোষ {backgroundCtx?.provider ? `(${backgroundCtx.provider})` : ''}
                                    </span>
                                    <button type="button" className="modal-ai-notice-close" onClick={() => setShowBackground(false)} aria-label="প্রেক্ষাপট বন্ধ করুন">
                                        <X size={15} />
                                    </button>
                                </div>
                                {backgroundLoading ? (
                                    <p style={{ margin: 0, fontSize: '0.9rem' }}>আর্কাইভ থেকে প্রেক্ষাপট খোঁজা হচ্ছে...</p>
                                ) : backgroundCtx ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.88rem' }}>
                                        <p style={{ margin: 0 }}>{backgroundCtx.background}</p>
                                        {backgroundCtx.glossary.length > 0 && (
                                            <ul style={{ margin: 0, paddingLeft: 18 }}>
                                                {backgroundCtx.glossary.map((g, i) => (
                                                    <li key={i}><strong>{g.term}:</strong> {g.explanation}</li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                ) : null}
                            </section>
                        )}

                        {showStoryline && (
                            <section className="modal-ai-qa-panel fade-in" aria-label="ঘটনার ধারাবাহিকতা">
                                <div className="modal-ai-qa-head">
                                    <span className="modal-ai-qa-title">
                                        <GitBranch size={15} />
                                        নতুন কী যুক্ত হয়েছে {storyline?.provider ? `(${storyline.provider})` : ''}
                                    </span>
                                    <button type="button" className="modal-ai-notice-close" onClick={() => setShowStoryline(false)} aria-label="ধারাবাহিকতা বন্ধ করুন">
                                        <X size={15} />
                                    </button>
                                </div>
                                {storylineLoading ? (
                                    <p style={{ margin: 0, fontSize: '0.9rem' }}>ঘটনার ধারাবাহিকতা তৈরি হচ্ছে...</p>
                                ) : storyline ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.88rem' }}>
                                        <p style={{ margin: 0 }}>{storyline.deltaSummary}</p>
                                        {storyline.events.length > 1 && (
                                            <ul style={{ margin: 0, paddingLeft: 18 }}>
                                                {storyline.events.map((ev, i) => (
                                                    <li key={`${ev.articleId}-${i}`}><strong>{ev.dateLabel} ({ev.source}):</strong> {ev.title}</li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                ) : null}
                            </section>
                        )}

                        {showAiQa && (
                            <section className="modal-ai-qa-panel fade-in" aria-label="AI প্রশ্নোত্তর">
                                <div className="modal-ai-qa-head">
                                    <span className="modal-ai-qa-title">
                                        <Sparkles size={15} />
                                        এই প্রতিবেদন সম্পর্কে জিজ্ঞাসা করুন (লোকাল AI)
                                    </span>
                                    <button
                                        type="button"
                                        className="modal-ai-notice-close"
                                        onClick={() => setShowAiQa(false)}
                                        aria-label="AI প্যানেল বন্ধ করুন"
                                    >
                                        <X size={15} />
                                    </button>
                                </div>

                                <div className="modal-ai-qa-chips">
                                    {['মূল পয়েন্ট কী?', 'এটি কেন গুরুত্বপূর্ণ?', 'সহজ ভাষায় ব্যাখ্যা করুন'].map((chip) => (
                                        <button
                                            key={chip}
                                            type="button"
                                            className="modal-ai-qa-chip"
                                            onClick={() => void handleAskArticle(chip)}
                                            disabled={qaLoading}
                                        >
                                            {chip}
                                        </button>
                                    ))}
                                </div>

                                {qaExcerpt && (
                                    <div className="modal-ai-qa-excerpt">
                                        <span>নির্বাচিত অংশ: “{qaExcerpt.slice(0, 120)}”</span>
                                        <button type="button" onClick={() => setQaExcerpt(null)} aria-label="অংশ সরান">
                                            <X size={12} />
                                        </button>
                                    </div>
                                )}

                                {(qaHistory.length > 0 || (qaLoading && qaStreamText)) && (
                                    <div className="modal-ai-qa-messages">
                                        {qaHistory.map((item, idx) => (
                                            <div key={idx} className="modal-ai-qa-entry">
                                                <div className="modal-ai-qa-q">{item.question}</div>
                                                <div className="modal-ai-qa-a">
                                                    <p>{item.response.answer}</p>
                                                    <span className="modal-ai-qa-provider">{item.response.provider}</span>
                                                </div>
                                            </div>
                                        ))}
                                        {qaLoading && qaStreamText && (
                                            <div className="modal-ai-qa-entry">
                                                <div className="modal-ai-qa-a">
                                                    <p>{qaStreamText}</p>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                <form
                                    className="modal-ai-qa-form"
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        void handleAskArticle(qaInput);
                                    }}
                                >
                                    <input
                                        type="text"
                                        className="modal-ai-qa-input"
                                        value={qaInput}
                                        onChange={(e) => setQaInput(e.target.value)}
                                        placeholder="প্রতিবেদনটি নিয়ে যেকোনো প্রশ্ন লিখুন..."
                                        disabled={qaLoading}
                                    />
                                    <button
                                        type="submit"
                                        className="modal-ai-qa-submit"
                                        disabled={qaLoading || !qaInput.trim()}
                                        aria-label="প্রশ্ন পাঠান"
                                    >
                                        {qaLoading ? <Loader size={15} className="spin" /> : <Send size={15} />}
                                    </button>
                                </form>
                            </section>
                        )}

                        <div className="modal-actions">
                            <button
                                type="button"
                                className={`modal-action-btn ${showAiQa ? 'is-bookmarked' : ''}`}
                                onClick={() => setShowAiQa((prev) => !prev)}
                                title="এই প্রতিবেদন সম্পর্কে লোকাল AI-কে প্রশ্ন করুন"
                            >
                                <Sparkles size={16} strokeWidth={2} />
                                <span>AI প্রশ্ন</span>
                            </button>
                            <button
                                type="button"
                                className={`modal-action-btn ${showTranslated ? 'is-bookmarked' : ''}`}
                                onClick={() => void handleToggleTranslate()}
                                title="লোকাল AI দিয়ে বাংলা ↔ ইংরেজি অনুবাদ"
                            >
                                <Languages size={16} strokeWidth={2} />
                                <span>{showTranslated ? 'মূল লেখা' : 'অনুবাদ'}</span>
                            </button>
                            <button
                                type="button"
                                className={`modal-action-btn ${showKeyFacts ? 'is-bookmarked' : ''}`}
                                onClick={() => void handleToggleKeyFacts()}
                                title="কে, কী, কখন, কোথায় ও মূল সংখ্যা"
                            >
                                <ListChecks size={16} strokeWidth={2} />
                                <span>মূল তথ্য</span>
                            </button>
                            <button
                                type="button"
                                className={`modal-action-btn ${showBackground ? 'is-bookmarked' : ''}`}
                                onClick={() => void handleToggleBackground()}
                                title="আর্কাইভ প্রেক্ষাপট ও শব্দকোষ"
                            >
                                <BookOpen size={16} strokeWidth={2} />
                                <span>প্রেক্ষাপট</span>
                            </button>
                            <button
                                type="button"
                                className={`modal-action-btn ${showStoryline ? 'is-bookmarked' : ''}`}
                                onClick={() => void handleToggleStoryline()}
                                title="আগের খবরের তুলনায় নতুন কী যুক্ত হয়েছে"
                            >
                                <GitBranch size={16} strokeWidth={2} />
                                <span>ধারাবাহিকতা</span>
                            </button>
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

            {contextMenu && (
                <div
                    ref={contextMenuRef}
                    className="cleaner-context-menu"
                    role="menu"
                    aria-label="টেক্সট ক্লিনার মেনু"
                    style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
                >
                    <div className="cleaner-context-preview" title={contextMenu.selectedText}>
                        “{contextMenu.selectedText.length > 36
                            ? `${contextMenu.selectedText.slice(0, 36)}…`
                            : contextMenu.selectedText}”
                    </div>

                    <button
                        type="button"
                        role="menuitem"
                        className="cleaner-context-item"
                        onClick={handleCopySelectedText}
                    >
                        <Copy size={15} />
                        <span>কপি করুন</span>
                    </button>

                    <button
                        type="button"
                        role="menuitem"
                        className="cleaner-context-item cleaner-context-item-accent"
                        onClick={handleExplainSelectedText}
                    >
                        <Sparkles size={15} />
                        <div className="cleaner-context-item-text">
                            <span>AI দিয়ে ব্যাখ্যা করুন</span>
                            <small>প্রতিবেদনের আলোকে সহজ ব্যাখ্যা</small>
                        </div>
                    </button>

                    <div className="cleaner-context-divider" role="separator" />

                    {effectiveSourceId && (
                        <button
                            type="button"
                            role="menuitem"
                            className="cleaner-context-item cleaner-context-item-accent"
                            onClick={() => handleAddToCleanerDatabase(false)}
                        >
                            <Eraser size={15} />
                            <div className="cleaner-context-item-text">
                                <span>ক্লিনার ডাটাবেজে যোগ করুন</span>
                                <small>{source || effectiveSourceId}-এর জন্য</small>
                            </div>
                        </button>
                    )}

                    <button
                        type="button"
                        role="menuitem"
                        className="cleaner-context-item cleaner-context-item-accent"
                        onClick={() => handleAddToCleanerDatabase(true)}
                    >
                        <Globe size={15} />
                        <div className="cleaner-context-item-text">
                            <span>সব উৎসের ক্লিনারে যোগ করুন</span>
                            <small>সকল পত্রিকার জন্য প্রযোজ্য</small>
                        </div>
                    </button>
                </div>
            )}

            {cleanerToast && (
                <div className="cleaner-toast" role="status" aria-live="polite">
                    <Eraser size={16} className="cleaner-toast-icon" />
                    <span className="cleaner-toast-message">
                        ক্লিনার ডাটাবেজে যোগ হয়েছে ({cleanerToast.isGlobal ? 'সব উৎস' : source || cleanerToast.targetSourceId}):{' '}
                        <strong>
                            “{cleanerToast.text.length > 28 ? `${cleanerToast.text.slice(0, 28)}…` : cleanerToast.text}”
                        </strong>
                    </span>
                    <button
                        type="button"
                        className="cleaner-toast-undo"
                        onClick={handleUndoCleanerPattern}
                    >
                        <Undo2 size={14} />
                        <span>বাতিল</span>
                    </button>
                </div>
            )}

            {showShareCard && (
                <LazyFeatureBoundary onClose={() => setShowShareCard(false)} loadingLabel="ফটো কার্ড লোড হচ্ছে...">
                    <ShareCard news={newsWithImage} onClose={() => setShowShareCard(false)} />
                </LazyFeatureBoundary>
            )}
        </>
    );
};

export default NewsModal;
