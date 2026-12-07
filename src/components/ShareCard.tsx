import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { renderPhotoCardToCanvas } from '../utils/photoCardRenderer';
import { downloadBlob } from '../utils/downloadBlob';
import {
    Download,
    Share2,
    X,
    Image as ImageIcon,
    Copy,
    Check,
    Sparkles,
    AlignLeft,
    AlertCircle,
    Loader2
} from 'lucide-react';
import { parsePublicationDate } from '../utils/dateUtils';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import {
    generateExtractiveSummary,
    requestFullArticleSummary,
    subscribeArticleSummary
} from '../utils/textAnalysis';
import {
    getPreference,
    setPreference,
    PREFERENCE_KEYS
} from '../services/database/repositories/preferencesRepository';
import {
    PHOTO_CARD_TEMPLATES,
    ASPECT_RATIOS,
    FOCAL_POSITIONS,
    parseHeadlineSegments,
    getHeadlineFontSize,
    getSummaryFontSize,
    escapeCssUrl,
    resolveImageToDataUrl
} from '../utils/photoCardUtils';
import type { NewsArticle } from '../types';
import './ShareCard.css';

const DEFAULT_CTA_TEXT = 'বিস্তারিত পড়ুন বাংলার খবর অ্যাপে';

interface RatioSpec {
    id: string;
    label: string;
    width: number;
    height: number;
    exportScale: number;
}

interface PhotoCardPrefs {
    template: string;
    ratioId: string;
    focalId: string;
    highlightEnabled: boolean;
    showCategory: boolean;
    showSummary: boolean;
    showCta: boolean;
}

interface PhotoCardSurfaceProps {
    template: string;
    ratio: RatioSpec;
    title: string;
    summary?: string;
    showSummary: boolean;
    imageUrl?: string | null;
    hasUsableImage: boolean;
    focalCssValue: string;
    source: string;
    sourceColor: string;
    category: string;
    formattedDate: string;
    highlightEnabled: boolean;
    showCategory: boolean;
    showCta: boolean;
    ctaText: string;
}

function PhotoCardSurface({
    template,
    ratio,
    title,
    summary,
    showSummary,
    imageUrl,
    hasUsableImage,
    focalCssValue,
    source,
    sourceColor,
    category,
    formattedDate,
    highlightEnabled,
    showCategory,
    showCta,
    ctaText
}: PhotoCardSurfaceProps) {
    const trimmedSummary = showSummary ? (summary || '').trim() : '';
    const hasSummary = trimmedSummary.length > 0;

    const headlineSegments = useMemo(
        () => parseHeadlineSegments(title, highlightEnabled),
        [title, highlightEnabled]
    );

    const headlineFontSize = useMemo(
        () => getHeadlineFontSize(title, template, ratio.id, hasSummary),
        [title, template, ratio.id, hasSummary]
    );

    const summaryFontSize = useMemo(
        () => getSummaryFontSize(template, ratio.id),
        [template, ratio.id]
    );

    const safeAccent = sourceColor || '#dc2626';
    const photoStyle = hasUsableImage
        ? {
              backgroundImage: `url("${escapeCssUrl(imageUrl || '')}")`,
              backgroundSize: 'cover',
              backgroundPosition: focalCssValue,
              backgroundRepeat: 'no-repeat'
          }
        : undefined;

    const renderHeadline = () => (
        <h2
            className="pc-headline"
            style={{ fontSize: `${headlineFontSize}px` }}
        >
            {headlineSegments.map((seg: { text: string; highlight?: boolean }, idx: number) =>
                seg.highlight ? (
                    <span key={idx} className="pc-headline-highlight">
                        {seg.text}
                    </span>
                ) : (
                    <React.Fragment key={idx}>{seg.text}</React.Fragment>
                )
            )}
        </h2>
    );

    const renderBrandMark = (variant = 'light') => (
        <div className={`pc-brand pc-brand--${variant}`}>
            <img
                src="/icon.png"
                alt=""
                className="pc-brand-icon"
                aria-hidden="true"
            />
            <span className="pc-brand-name">বাংলার খবর</span>
        </div>
    );

    const renderSummary = () =>
        hasSummary ? (
            <p className="pc-summary" style={{ fontSize: `${summaryFontSize}px` }}>
                {trimmedSummary}
            </p>
        ) : null;

    const summaryModifier = hasSummary ? ' pc-has-summary' : '';

    const canvasStyle = {
        width: `${ratio.width}px`,
        height: `${ratio.height}px`,
        '--pc-accent': safeAccent
    } as React.CSSProperties;

    if (template === 'editorial-light') {
        return (
            <div
                className={`pc-canvas pc-tpl-editorial pc-ratio-${ratio.id}${summaryModifier}`}
                style={canvasStyle}
            >
                <div className="pc-editorial-top-rule" />
                <div className="pc-editorial-header">
                    {renderBrandMark('dark')}
                    <span className="pc-editorial-date">{formattedDate}</span>
                </div>

                <div className="pc-editorial-media-wrap">
                    {hasUsableImage ? (
                        <div className="pc-photo-box" data-pc-photo="true" style={photoStyle} />
                    ) : (
                        <div className="pc-photo-fallback pc-photo-fallback--light">
                            <span>{source || 'বাংলার খবর'}</span>
                        </div>
                    )}
                </div>

                <div className="pc-editorial-body">
                    {showCategory && category && (
                        <div className="pc-editorial-kicker">
                            <span className="pc-kicker-bar" />
                            <span>{category}</span>
                        </div>
                    )}
                    {renderHeadline()}
                    {renderSummary()}
                </div>

                <div className="pc-editorial-footer">
                    <span className="pc-editorial-cta">
                        {source ? `সংবাদ সূত্র: ${source}` : 'বাংলা সংবাদ সংগ্রাহক'}
                    </span>
                    {showCta && <span className="pc-editorial-cta">{ctaText}</span>}
                </div>
            </div>
        );
    }

    if (template === 'breaking-band') {
        return (
            <div
                className={`pc-canvas pc-tpl-breaking pc-ratio-${ratio.id}${summaryModifier}`}
                style={canvasStyle}
            >
                <div className="pc-breaking-corner-stripes" aria-hidden="true" />
                <div className="pc-breaking-topbar">
                    <span className="pc-breaking-badge">
                        <span className="pc-live-dot" />
                        {showCategory && category ? category : 'সর্বশেষ'}
                    </span>
                    <span className="pc-breaking-date">{formattedDate}</span>
                </div>

                <div className="pc-breaking-media-wrap">
                    {hasUsableImage ? (
                        <div className="pc-photo-box" data-pc-photo="true" style={photoStyle} />
                    ) : (
                        <div className="pc-photo-fallback pc-photo-fallback--dark">
                            <span>{source || 'বাংলার খবর'}</span>
                        </div>
                    )}
                    <div className="pc-breaking-photo-accent" />
                </div>

                <div className="pc-breaking-body">
                    {renderHeadline()}
                    {renderSummary()}
                    {showCta && <p className="pc-breaking-cta">{ctaText}</p>}
                </div>

                <div className="pc-breaking-footer">
                    {renderBrandMark('light')}
                    {source && (
                        <span className="pc-breaking-source">সূত্র: {source}</span>
                    )}
                </div>
            </div>
        );
    }

    if (template === 'quote-card') {
        return (
            <div
                className={`pc-canvas pc-tpl-quote pc-ratio-${ratio.id}${summaryModifier}`}
                style={canvasStyle}
            >
                {hasUsableImage && (
                    <div className="pc-quote-bg-photo" data-pc-photo="true" style={photoStyle} aria-hidden="true" />
                )}
                <div className="pc-quote-bg-overlay" aria-hidden="true" />
                <div className="pc-quote-frame">
                    <div className="pc-quote-topbar">
                        {showCategory && category ? (
                            <span className="pc-quote-category">{category}</span>
                        ) : (
                            <span className="pc-quote-category">মন্তব্য / শিরোনাম</span>
                        )}
                        <span className="pc-quote-date">{formattedDate}</span>
                    </div>

                    <div className="pc-quote-center">
                        <div className="pc-quote-mark" aria-hidden="true">“</div>
                        {renderHeadline()}
                        {renderSummary()}
                        <div className="pc-quote-divider" />
                        {source && (
                            <div className="pc-quote-attribution">
                                <span
                                    className="pc-source-dot"
                                    style={{ backgroundColor: safeAccent }}
                                />
                                <span>{source}</span>
                            </div>
                        )}
                    </div>

                    <div className="pc-quote-footer">
                        {renderBrandMark('light')}
                        {showCta && <span className="pc-quote-cta">{ctaText}</span>}
                    </div>
                </div>
            </div>
        );
    }

    // Default: 'tv-dark' (Jamuna TV / Somoy TV Full-Bleed style)
    return (
        <div
            className={`pc-canvas pc-tpl-tv-dark pc-ratio-${ratio.id}${summaryModifier}`}
            style={canvasStyle}
        >
            {hasUsableImage ? (
                <div className="pc-tv-bg-photo" data-pc-photo="true" style={photoStyle} />
            ) : (
                <div className="pc-tv-bg-fallback" />
            )}
            <div className="pc-tv-scrim" aria-hidden="true" />

            <div className="pc-tv-topbar">
                {showCategory && category ? (
                    <span className="pc-tv-ribbon">
                        <span className="pc-live-dot" />
                        {category}
                    </span>
                ) : (
                    <span className="pc-tv-ribbon">
                        <span className="pc-live-dot" />
                        সংবাদ
                    </span>
                )}
                <span className="pc-tv-date">{formattedDate}</span>
            </div>

            <div className="pc-tv-bottom">
                <div className="pc-tv-headline-wrap">
                    <div className="pc-tv-accent-bar" aria-hidden="true" />
                    <div className="pc-tv-headline-col">
                        {renderHeadline()}
                        {renderSummary()}
                        {showCta && <p className="pc-tv-cta">{ctaText}</p>}
                    </div>
                </div>

                <div className="pc-tv-footer">
                    {renderBrandMark('light')}
                    {source && (
                        <div className="pc-tv-source">
                            <span
                                className="pc-source-dot"
                                style={{ backgroundColor: safeAccent }}
                            />
                            <span>সূত্র: {source}</span>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

interface ShareCardProps {
    news?: NewsArticle | null;
    onClose?: () => void;
}

const ShareCard = ({ news, onClose }: ShareCardProps) => {
    const { title = '', image, source = '', sourceColor = '#ed1c24', category = '', pubDate } = news || {};

    const modalRef = useRef<HTMLDivElement>(null);
    const previewStageRef = useRef<HTMLDivElement>(null);
    const statusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [template, setTemplate] = useState(image ? 'tv-dark' : 'quote-card');
    const [ratioId, setRatioId] = useState('square');
    const [focalId, setFocalId] = useState('top');
    const [highlightEnabled, setHighlightEnabled] = useState(true);
    const [showCategory, setShowCategory] = useState(true);
    const [showSummary, setShowSummary] = useState(true);
    const [showCta, setShowCta] = useState(true);
    const [fullSummary, setFullSummary] = useState('');
    const [summaryLoading, setSummaryLoading] = useState(false);
    const [imageBroken, setImageBroken] = useState(false);
    const [exportImageUrl, setExportImageUrl] = useState<string | null>(null);
    const imageDataUrlPromiseRef = useRef<Promise<string | null> | null>(null);
    const userModifiedPrefsRef = useRef(false);
    const latestPrefsRef = useRef<PhotoCardPrefs>({
        template: image ? 'tv-dark' : 'quote-card',
        ratioId: 'square',
        focalId: 'top',
        highlightEnabled: true,
        showCategory: true,
        showSummary: true,
        showCta: true
    });

    const articleKey = String(news?.id || news?.link || '');
    const inlineBody = news?.contentHtml || news?.content || news?.shortContent || '';
    const newsRef = useRef(news);
    newsRef.current = news;

    // Instant synchronous summary from already-available article text (0ms, never blocks on network/queues)
    const instantSummary = useMemo(() => {
        const prebuilt = typeof news?.summary === 'string' ? news.summary.trim() : '';
        if (prebuilt.length >= 25) return prebuilt;
        if (inlineBody.trim().length >= 50) {
            return generateExtractiveSummary(inlineBody, title);
        }
        return '';
    }, [news?.summary, inlineBody, title]);

    const activeSummary = fullSummary || instantSummary;

    // Upgrade to cached/scraped whole-article summary in the background with priority & strict timeout
    useEffect(() => {
        setFullSummary('');
        const currentNews = newsRef.current;
        if (!currentNews) {
            setSummaryLoading(false);
            return undefined;
        }

        let cancelled = false;
        const controller = new AbortController();

        const unsub = articleKey
            ? subscribeArticleSummary(articleKey, (updated) => {
                  if (!cancelled && updated) {
                      setFullSummary(updated);
                      setSummaryLoading(false);
                  }
              })
            : () => {};

        // Safety timer guarantees the chip spinner can never hang indefinitely
        const spinnerTimeout = setTimeout(() => {
            if (!cancelled) {
                setSummaryLoading(false);
                controller.abort();
            }
        }, 8000);

        setSummaryLoading(true);
        requestFullArticleSummary(currentNews, { signal: controller.signal, priority: true })
            .then((summary) => {
                if (!cancelled && summary) {
                    setFullSummary(summary);
                }
            })
            .catch(() => {})
            .finally(() => {
                clearTimeout(spinnerTimeout);
                if (!cancelled) setSummaryLoading(false);
            });

        return () => {
            cancelled = true;
            clearTimeout(spinnerTimeout);
            controller.abort();
            unsub();
        };
    }, [articleKey, title, inlineBody]);

    // Hydrate saved Photo Card Studio preferences from SQLite on open
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const saved = (await getPreference(PREFERENCE_KEYS.PHOTO_CARD_PREFS, null)) as Record<string, unknown> | null;
                if (cancelled || userModifiedPrefsRef.current || !saved || typeof saved !== 'object') {
                    return;
                }

                const validTemplateIds = new Set(PHOTO_CARD_TEMPLATES.map((t) => t.id));
                const validRatioIds = new Set(ASPECT_RATIOS.map((r) => r.id));
                const validFocalIds = new Set(FOCAL_POSITIONS.map((f) => f.id));

                const next = { ...latestPrefsRef.current };
                if (typeof saved.template === 'string' && validTemplateIds.has(saved.template)) {
                    next.template = saved.template;
                    setTemplate(saved.template);
                }
                if (typeof saved.ratioId === 'string' && validRatioIds.has(saved.ratioId)) {
                    next.ratioId = saved.ratioId;
                    setRatioId(saved.ratioId);
                }
                if (typeof saved.focalId === 'string' && validFocalIds.has(saved.focalId)) {
                    next.focalId = saved.focalId;
                    setFocalId(saved.focalId);
                }
                if (typeof saved.highlightEnabled === 'boolean') {
                    next.highlightEnabled = saved.highlightEnabled;
                    setHighlightEnabled(saved.highlightEnabled);
                }
                if (typeof saved.showCategory === 'boolean') {
                    next.showCategory = saved.showCategory;
                    setShowCategory(saved.showCategory);
                }
                if (typeof saved.showSummary === 'boolean') {
                    next.showSummary = saved.showSummary;
                    setShowSummary(saved.showSummary);
                }
                if (typeof saved.showCta === 'boolean') {
                    next.showCta = saved.showCta;
                    setShowCta(saved.showCta);
                }
                latestPrefsRef.current = next;
            } catch {
                // Non-fatal: keep defaults if preferences storage is unavailable
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const persistPhotoCardPrefs = useCallback((patch: Partial<PhotoCardPrefs>) => {
        userModifiedPrefsRef.current = true;
        const next = { ...latestPrefsRef.current, ...patch };
        latestPrefsRef.current = next;
        setPreference(PREFERENCE_KEYS.PHOTO_CARD_PREFS, next).catch((err) => {
            console.warn('Failed to persist Photo Card preferences:', err);
        });
    }, []);

    const handleTemplateChange = useCallback((nextTemplate: string) => {
        setTemplate(nextTemplate);
        persistPhotoCardPrefs({ template: nextTemplate });
    }, [persistPhotoCardPrefs]);

    const handleRatioChange = useCallback((nextRatioId: string) => {
        setRatioId(nextRatioId);
        persistPhotoCardPrefs({ ratioId: nextRatioId });
    }, [persistPhotoCardPrefs]);

    const handleFocalChange = useCallback((nextFocalId: string) => {
        setFocalId(nextFocalId);
        persistPhotoCardPrefs({ focalId: nextFocalId });
    }, [persistPhotoCardPrefs]);

    const handleToggleHighlight = useCallback(() => {
        setHighlightEnabled((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ highlightEnabled: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const handleToggleCategory = useCallback(() => {
        setShowCategory((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ showCategory: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const handleToggleSummary = useCallback(() => {
        setShowSummary((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ showSummary: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const handleToggleCta = useCallback(() => {
        setShowCta((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ showCta: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const [previewScale, setPreviewScale] = useState(0.65);
    const [exportingAction, setExportingAction] = useState<'download' | 'copy' | 'share' | null>(null);
    const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    useModalFocusTrap(true, modalRef, onClose);

    const activeRatio = useMemo(
        () => ASPECT_RATIOS.find((r) => r.id === ratioId) || ASPECT_RATIOS[0],
        [ratioId]
    );

    const activeFocal = useMemo(
        () => FOCAL_POSITIONS.find((f) => f.id === focalId) || FOCAL_POSITIONS[0],
        [focalId]
    );

    const hasUsableImage = Boolean(image && !imageBroken);

    const formattedDate = useMemo(() => {
        const primary = !news?.isDateUnknown ? parsePublicationDate(pubDate) : null;
        const resolved =
            primary ||
            parsePublicationDate(news?.cachedAt ?? news?.fetchedAt) ||
            new Date();
        return resolved.toLocaleDateString('bn-BD', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });
    }, [news?.isDateUnknown, news?.cachedAt, news?.fetchedAt, pubDate]);

    // Preload image to detect broken URLs cleanly and resolve into a CORS-safe data: URL for html2canvas
    useEffect(() => {
        setExportImageUrl(null);
        imageDataUrlPromiseRef.current = null;

        if (!image) {
            setImageBroken(false);
            return;
        }
        let cancelled = false;

        // Kick off CORS-safe data: URL resolution in parallel (uses Tauri native HTTP or CORS proxy)
        const dataUrlPromise = resolveImageToDataUrl(image)
            .then((resolved) => {
                if (!cancelled && resolved) {
                    setExportImageUrl(resolved);
                    setImageBroken(false);
                }
                return resolved;
            })
            .catch(() => null);
        imageDataUrlPromiseRef.current = dataUrlPromise;

        const img = new window.Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            if (!cancelled) setImageBroken(false);
        };
        img.onerror = () => {
            // Retry without crossOrigin in case CDN blocks anonymous CORS header
            const fallbackImg = new window.Image();
            fallbackImg.onload = () => {
                if (!cancelled) setImageBroken(false);
            };
            fallbackImg.onerror = () => {
                dataUrlPromise.then((resolved) => {
                    if (!cancelled && !resolved) setImageBroken(true);
                });
            };
            fallbackImg.src = image;
        };
        img.src = image;
        return () => {
            cancelled = true;
        };
    }, [image]);

    // Keep live preview crisply scaled to the available preview pane
    useEffect(() => {
        const updateScale = () => {
            const el = previewStageRef.current;
            if (!el) return;
            const availableWidth = Math.max(240, el.clientWidth - 24);
            const maxPreviewHeight = ratioId === 'story' ? 460 : 420;
            const scaleByWidth = availableWidth / activeRatio.width;
            const scaleByHeight = maxPreviewHeight / activeRatio.height;
            setPreviewScale(Math.min(1, scaleByWidth, scaleByHeight));
        };

        updateScale();

        if (typeof ResizeObserver !== 'undefined' && previewStageRef.current) {
            const observer = new ResizeObserver(updateScale);
            observer.observe(previewStageRef.current);
            return () => observer.disconnect();
        }

        window.addEventListener('resize', updateScale);
        return () => window.removeEventListener('resize', updateScale);
    }, [activeRatio.width, activeRatio.height, ratioId]);

    useEffect(() => {
        return () => {
            if (statusTimeoutRef.current) {
                clearTimeout(statusTimeoutRef.current);
            }
        };
    }, []);

    const flashStatus = useCallback((type: 'success' | 'error', text: string) => {
        if (statusTimeoutRef.current) {
            clearTimeout(statusTimeoutRef.current);
        }
        setStatusMessage({ type, text });
        statusTimeoutRef.current = setTimeout(() => {
            setStatusMessage(null);
        }, 3500);
    }, []);

    const captureCardBlob = useCallback(async (mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg'): Promise<Blob> => {
        if (document.fonts?.ready) {
            await document.fonts.ready;
        }

        // Wait for CORS-safe local data: URL so Canvas 2D never taints on cross-origin photos
        let safePhotoUrl = exportImageUrl;
        if (!safePhotoUrl && hasUsableImage && imageDataUrlPromiseRef.current) {
            safePhotoUrl = await Promise.race([
                imageDataUrlPromiseRef.current,
                new Promise<string | null>((resolve) => setTimeout(() => resolve(null), 6000))
            ]);
        }

        const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('কার্ড তৈরি করতে সময় বেশি লেগেছে')), 12000)
        );

        const outputCanvas = await Promise.race([
            renderPhotoCardToCanvas({
                template,
                ratio: activeRatio,
                title,
                summary: activeSummary,
                showSummary,
                imageUrl: safePhotoUrl || image,
                hasUsableImage,
                focalId,
                source,
                sourceColor,
                category,
                formattedDate,
                highlightEnabled,
                showCategory,
                showCta,
                ctaText: DEFAULT_CTA_TEXT
            }),
            timeoutPromise
        ]);

        const quality = mimeType === 'image/jpeg' ? 0.96 : 1.0;

        return new Promise<Blob>((resolve, reject) => {
            try {
                outputCanvas.toBlob((blob) => {
                    if (blob) resolve(blob);
                    else reject(new Error('ছবি তৈরি করা যায়নি'));
                }, mimeType, quality);
            } catch (err) {
                reject(err);
            }
        });
    }, [
        activeRatio,
        activeSummary,
        category,
        exportImageUrl,
        focalId,
        formattedDate,
        hasUsableImage,
        highlightEnabled,
        image,
        showCategory,
        showCta,
        showSummary,
        source,
        sourceColor,
        template,
        title
    ]);

    const saveBlobToDisk = useCallback(async (blob: Blob) => {
        const filename = `bangla-news-${template}-${ratioId}-${Date.now()}.jpg`;
        if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
            const { save } = await import('@tauri-apps/plugin-dialog');
            const { writeFile } = await import('@tauri-apps/plugin-fs');

            const filePath = await save({
                defaultPath: filename,
                filters: [{ name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }]
            });

            if (filePath) {
                const buffer = await blob.arrayBuffer();
                await writeFile(filePath, new Uint8Array(buffer));
                return true;
            }
            return false;
        }

        downloadBlob(blob, filename);
        return true;
    }, [ratioId, template]);

    const handleDownload = async () => {
        if (exportingAction) return;
        setExportingAction('download');
        try {
            const blob = await captureCardBlob('image/jpeg');
            const saved = await saveBlobToDisk(blob);
            if (saved) {
                flashStatus('success', 'ফটো কার্ড সফলভাবে সংরক্ষণ করা হয়েছে!');
            }
        } catch (error) {
            console.error('Download failed:', error);
            flashStatus('error', `সংরক্ষণ ব্যর্থ হয়েছে: ${(error as { message?: string } | null)?.message || 'অজানা ত্রুটি'}`);
        } finally {
            setExportingAction(null);
        }
    };

    const handleCopyImage = async () => {
        if (exportingAction) return;
        setExportingAction('copy');
        try {
            if (
                navigator.clipboard &&
                typeof navigator.clipboard.write === 'function' &&
                typeof window.ClipboardItem !== 'undefined'
            ) {
                // Web Clipboard API requires image/png for reliable image writes
                const pngBlob = await captureCardBlob('image/png');
                await navigator.clipboard.write([
                    new window.ClipboardItem({ 'image/png': pngBlob })
                ]);
                flashStatus('success', 'ছবি ক্লিপবোর্ডে কপি হয়েছে! এখন ফেসবুকে পেস্ট করুন।');
            } else {
                const jpgBlob = await captureCardBlob('image/jpeg');
                const saved = await saveBlobToDisk(jpgBlob);
                if (saved) {
                    flashStatus('success', 'ক্লিপবোর্ড সমর্থিত নয় — ছবি ডাউনলোড করা হয়েছে।');
                }
            }
        } catch (error) {
            console.error('Copy failed:', error);
            flashStatus('error', 'ক্লিপবোর্ডে কপি করা যায়নি। ডাউনলোড করে শেয়ার করুন।');
        } finally {
            setExportingAction(null);
        }
    };

    const handleShare = async () => {
        if (exportingAction) return;
        setExportingAction('share');
        try {
            const blob = await captureCardBlob('image/jpeg');
            const file = new File([blob], `bangla-news-${template}.jpg`, { type: 'image/jpeg' });

            if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                    files: [file],
                    title,
                    text: title
                });
                flashStatus('success', 'শেয়ার করা হয়েছে!');
            } else {
                const saved = await saveBlobToDisk(blob);
                if (saved) {
                    flashStatus('success', 'ডাউনলোড করা হয়েছে — এখন সরাসরি শেয়ার করুন।');
                }
            }
        } catch (error) {
            if ((error as { name?: string } | null)?.name !== 'AbortError') {
                console.error('Share failed:', error);
                flashStatus('error', 'শেয়ার করা যায়নি।');
            }
        } finally {
            setExportingAction(null);
        }
    };

    const cardProps = {
        template,
        ratio: activeRatio,
        title,
        summary: activeSummary,
        showSummary,
        imageUrl: exportImageUrl || image,
        hasUsableImage,
        focalCssValue: activeFocal.cssValue,
        source,
        sourceColor,
        category,
        formattedDate,
        highlightEnabled,
        showCategory,
        showCta,
        ctaText: DEFAULT_CTA_TEXT
    };

    const scaledWidth = Math.round(activeRatio.width * previewScale);
    const scaledHeight = Math.round(activeRatio.height * previewScale);

    return (
        <div
            className="share-card-overlay"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose?.();
            }}
        >
            <div
                className="share-card-studio"
                ref={modalRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="share-card-dialog-title"
                tabIndex={-1}
            >
                <div className="share-card-header">
                    <div className="share-card-title-group">
                        <ImageIcon size={20} className="share-card-title-icon" />
                        <div>
                            <h3 id="share-card-dialog-title" className="share-card-title">
                                ফটো কার্ড স্টুডিও
                            </h3>
                            <p className="share-card-subtitle">
                                {activeRatio.width * activeRatio.exportScale} × {activeRatio.height * activeRatio.exportScale} px • হাই-রেজোলিউশন JPG
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        className="share-card-close"
                        onClick={onClose}
                        aria-label="বন্ধ করুন"
                    >
                        <X size={20} />
                    </button>
                </div>

                <div className="share-card-body">
                    {/* Live Preview Column */}
                    <div className="share-card-stage" ref={previewStageRef}>
                        <div
                            className="share-card-scaled-frame"
                            style={{
                                width: `${scaledWidth}px`,
                                height: `${scaledHeight}px`
                            }}
                        >
                            <div
                                className="share-card-scaled-inner"
                                style={{
                                    width: `${activeRatio.width}px`,
                                    height: `${activeRatio.height}px`,
                                    transform: `scale(${previewScale})`
                                }}
                            >
                                <PhotoCardSurface {...cardProps} />
                            </div>
                        </div>
                    </div>

                    {/* Controls Column */}
                    <div className="share-card-controls">
                        {/* Template Picker */}
                        <div className="sc-control-group">
                            <span className="sc-control-label">টেমপ্লেট</span>
                            <div className="sc-template-grid" role="radiogroup" aria-label="টেমপ্লেট নির্বাচন">
                                {PHOTO_CARD_TEMPLATES.map((tpl) => (
                                    <button
                                        key={tpl.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={template === tpl.id}
                                        className={`sc-template-btn ${template === tpl.id ? 'active' : ''}`}
                                        onClick={() => handleTemplateChange(tpl.id)}
                                    >
                                        <span className="sc-template-name">{tpl.label}</span>
                                        <span className="sc-template-desc">{tpl.description}</span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Aspect Ratio Picker */}
                        <div className="sc-control-group">
                            <span className="sc-control-label">সাইজ (ফরম্যাট)</span>
                            <div className="sc-segmented sc-segmented--4" role="radiogroup" aria-label="সাইজ নির্বাচন">
                                {ASPECT_RATIOS.map((ratio) => (
                                    <button
                                        key={ratio.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={ratioId === ratio.id}
                                        className={`sc-seg-btn ${ratioId === ratio.id ? 'active' : ''}`}
                                        onClick={() => handleRatioChange(ratio.id)}
                                    >
                                        {ratio.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Photo Focal Point */}
                        {hasUsableImage && (
                            <div className="sc-control-group">
                                <span className="sc-control-label">ছবির ফোকাস (ক্রপ)</span>
                                <div className="sc-segmented" role="radiogroup" aria-label="ছবির ফোকাস">
                                    {FOCAL_POSITIONS.map((pos) => (
                                        <button
                                            key={pos.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={focalId === pos.id}
                                            className={`sc-seg-btn ${focalId === pos.id ? 'active' : ''}`}
                                            onClick={() => handleFocalChange(pos.id)}
                                        >
                                            {pos.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Quick Toggles */}
                        <div className="sc-control-group">
                            <span className="sc-control-label">অপশন</span>
                            <div className="sc-toggles">
                                <button
                                    type="button"
                                    aria-pressed={highlightEnabled}
                                    className={`sc-chip-toggle ${highlightEnabled ? 'active' : ''}`}
                                    onClick={handleToggleHighlight}
                                >
                                    <Sparkles size={14} />
                                    <span>হাইলাইট</span>
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={showCategory}
                                    className={`sc-chip-toggle ${showCategory ? 'active' : ''}`}
                                    onClick={handleToggleCategory}
                                >
                                    <span>ক্যাটাগরি</span>
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={showSummary}
                                    className={`sc-chip-toggle ${showSummary ? 'active' : ''}`}
                                    onClick={handleToggleSummary}
                                >
                                    {summaryLoading && showSummary && !activeSummary ? (
                                        <Loader2 size={14} className="sc-spin" />
                                    ) : (
                                        <AlignLeft size={14} />
                                    )}
                                    <span>সারাংশ</span>
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={showCta}
                                    className={`sc-chip-toggle ${showCta ? 'active' : ''}`}
                                    onClick={handleToggleCta}
                                >
                                    <span>ফুটার বার্তা</span>
                                </button>
                            </div>
                        </div>

                        {/* Status banner */}
                        {statusMessage && (
                            <div
                                className={`sc-status-banner sc-status-${statusMessage.type}`}
                                role="status"
                            >
                                {statusMessage.type === 'success' ? (
                                    <Check size={16} />
                                ) : (
                                    <AlertCircle size={16} />
                                )}
                                <span>{statusMessage.text}</span>
                            </div>
                        )}

                        {/* Export Actions */}
                        <div className="share-card-actions">
                            <button
                                type="button"
                                className="btn-download"
                                onClick={handleDownload}
                                disabled={Boolean(exportingAction)}
                            >
                                {exportingAction === 'download' ? (
                                    <Loader2 size={18} className="sc-spin" />
                                ) : (
                                    <Download size={18} />
                                )}
                                <span>ডাউনলোড</span>
                            </button>

                            <button
                                type="button"
                                className="btn-copy"
                                onClick={handleCopyImage}
                                disabled={Boolean(exportingAction)}
                            >
                                {exportingAction === 'copy' ? (
                                    <Loader2 size={18} className="sc-spin" />
                                ) : (
                                    <Copy size={18} />
                                )}
                                <span>কপি করুন</span>
                            </button>

                            <button
                                type="button"
                                className="btn-share"
                                onClick={handleShare}
                                disabled={Boolean(exportingAction)}
                            >
                                {exportingAction === 'share' ? (
                                    <Loader2 size={18} className="sc-spin" />
                                ) : (
                                    <Share2 size={18} />
                                )}
                                <span>শেয়ার</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ShareCard;
