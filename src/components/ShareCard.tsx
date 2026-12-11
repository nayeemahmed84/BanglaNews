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
    Loader2,
    Smile,
    Pencil,
    Upload,
    RotateCcw,
    ZoomIn,
    Move,
    QrCode,
    ScanFace
} from 'lucide-react';
import { detectSmartFrame } from '../utils/smartFraming';
import {
    getPhotoCardSummaryLimits,
    summarizeWholeArticleLocally,
} from '../services/localAi/aiFeatures';
import {
    createQrMatrix,
    isFinderModule,
    isInCenterCutout,
    isModuleDark,
    QR_CENTER_LABEL,
    type QrMatrixData
} from '../utils/qrCodeUtils';
import {
    CARICATURE_STYLES,
    generateCaricatureDataUrl,
    type CaricatureStyleId
} from '../utils/caricatureFilter';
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
import { getArticleById } from '../services/database/repositories/articlesRepository';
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
    showQr: boolean;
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
    photoZoom: number;
    photoPanX: number;
    photoPanY: number;
    source: string;
    sourceColor: string;
    category: string;
    formattedDate: string;
    highlightEnabled: boolean;
    showCategory: boolean;
    showCta: boolean;
    ctaText: string;
    qrMatrix: QrMatrixData | null;
}

interface PhotoCardQrBadgeProps {
    matrix: QrMatrixData;
    size: number;
    sourceName?: string;
    accentColor: string;
    theme: 'dark' | 'light';
    className?: string;
}

function PhotoCardQrBadge({ matrix, size, sourceName, accentColor, theme, className = '' }: PhotoCardQrBadgeProps) {
    const { moduleRects, finderOrigins, cutoutStyle } = useMemo(() => {
        const rects: Array<{ x: number; y: number }> = [];
        for (let row = 0; row < matrix.size; row++) {
            for (let col = 0; col < matrix.size; col++) {
                if (isFinderModule(row, col, matrix.size)) continue;
                if (isInCenterCutout(matrix, row, col)) continue;
                if (isModuleDark(matrix, row, col)) {
                    rects.push({ x: col, y: row });
                }
            }
        }
        const finders: Array<{ x: number; y: number }> = [
            { x: 0, y: 0 },
            { x: matrix.size - 7, y: 0 },
            { x: 0, y: matrix.size - 7 }
        ];
        const widthPct = ((matrix.clearEndCol - matrix.clearStartCol + 1) / matrix.size) * 100;
        const heightPct = ((matrix.clearEndRow - matrix.clearStartRow + 1) / matrix.size) * 100;
        return {
            moduleRects: rects,
            finderOrigins: finders,
            cutoutStyle: {
                width: `${Math.max(24, widthPct - 2)}%`,
                height: `${Math.max(18, heightPct - 2)}%`
            }
        };
    }, [matrix]);

    const quietPadding = Math.max(6, Math.round(size * 0.075));
    const cardRadius = Math.max(8, Math.round(size * 0.11));
    const trimmedSource = String(sourceName || '').trim();
    const captionFontSize = size >= 98 ? 9.5 : 8.5;

    return (
        <div
            className={`pc-qr-badge pc-qr-badge--${theme}${className ? ` ${className}` : ''}`}
            data-pc-qr="true"
            style={{
                width: `${size}px`,
                borderRadius: `${cardRadius}px`
            }}
            aria-label={trimmedSource ? `সংবাদ সূত্র: ${trimmedSource}` : 'সংবাদ সূত্রের কিউআর কোড'}
        >
            <div
                className="pc-qr-matrix-box"
                style={{
                    width: `${size}px`,
                    height: `${size}px`,
                    padding: `${quietPadding}px`
                }}
            >
                <div className="pc-qr-svg-wrap">
                    <svg
                        viewBox={`0 0 ${matrix.size} ${matrix.size}`}
                        width="100%"
                        height="100%"
                        shapeRendering="geometricPrecision"
                        aria-hidden="true"
                    >
                        {finderOrigins.map((f, idx) => (
                            <g key={idx}>
                                <rect
                                    x={f.x}
                                    y={f.y}
                                    width={7}
                                    height={7}
                                    rx={1.4}
                                    ry={1.4}
                                    fill="#0f172a"
                                />
                                <rect
                                    x={f.x + 1}
                                    y={f.y + 1}
                                    width={5}
                                    height={5}
                                    rx={0.9}
                                    ry={0.9}
                                    fill="#ffffff"
                                />
                                <rect
                                    x={f.x + 2}
                                    y={f.y + 2}
                                    width={3}
                                    height={3}
                                    rx={0.65}
                                    ry={0.65}
                                    fill="#0f172a"
                                />
                            </g>
                        ))}
                        {moduleRects.map((m, idx) => (
                            <rect
                                key={idx}
                                x={m.x}
                                y={m.y}
                                width={1.04}
                                height={1.04}
                                rx={0.28}
                                ry={0.28}
                                fill="#0f172a"
                            />
                        ))}
                    </svg>
                    <span
                        className="pc-qr-center-pill"
                        style={{
                            ...cutoutStyle,
                            borderColor: accentColor
                        }}
                    >
                        {QR_CENTER_LABEL}
                    </span>
                </div>
            </div>
            {trimmedSource && (
                <div
                    className="pc-qr-source-caption"
                    style={{ fontSize: `${captionFontSize}px` }}
                >
                    <span className="pc-qr-source-prefix" style={{ color: accentColor }}>
                        {QR_CENTER_LABEL}
                    </span>{' '}
                    <span className="pc-qr-source-name">{trimmedSource}</span>
                </div>
            )}
        </div>
    );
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
    photoZoom,
    photoPanX,
    photoPanY,
    source,
    sourceColor,
    category,
    formattedDate,
    highlightEnabled,
    showCategory,
    showCta,
    ctaText,
    qrMatrix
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
    const hasPhotoTransform = photoZoom !== 1 || photoPanX !== 0 || photoPanY !== 0;
    const photoStyle: React.CSSProperties | undefined = hasUsableImage
        ? {
              backgroundImage: `url("${escapeCssUrl(imageUrl || '')}")`,
              backgroundSize: 'cover',
              backgroundPosition: focalCssValue,
              backgroundRepeat: 'no-repeat',
              transform: hasPhotoTransform
                  ? `translate(${photoPanX}%, ${photoPanY}%) scale(${photoZoom})`
                  : undefined,
              transformOrigin: 'center center'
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
    const qrModifier = qrMatrix ? ' pc-has-qr' : '';
    const isLargeQrRatio = ratio.id === 'landscape' || ratio.id === 'story';
    const tvQrSize = isLargeQrRatio ? 100 : 92;
    const bodyQrSize = isLargeQrRatio ? 98 : 90;
    const quoteQrSize = isLargeQrRatio ? 92 : 84;

    const canvasStyle = {
        width: `${ratio.width}px`,
        height: `${ratio.height}px`,
        '--pc-accent': safeAccent
    } as React.CSSProperties;

    if (template === 'editorial-light') {
        const showEditorialFooter = !qrMatrix || showCta;
        return (
            <div
                className={`pc-canvas pc-tpl-editorial pc-ratio-${ratio.id}${summaryModifier}${qrModifier}`}
                style={canvasStyle}
            >
                <div className="pc-editorial-top-rule" />
                <div className="pc-editorial-header">
                    {renderBrandMark('dark')}
                    <span className="pc-editorial-date">{formattedDate}</span>
                </div>

                <div className="pc-editorial-media-wrap">
                    <div className="pc-media-clip-frame pc-editorial-media-frame">
                        {hasUsableImage ? (
                            <div className="pc-photo-box pc-photo-clip">
                                <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                            </div>
                        ) : (
                            <div className="pc-photo-fallback pc-photo-fallback--light">
                                <span>{source || 'বাংলার খবর'}</span>
                            </div>
                        )}
                    </div>
                    {qrMatrix && (
                        <PhotoCardQrBadge
                            matrix={qrMatrix}
                            size={bodyQrSize}
                            sourceName={source}
                            accentColor={safeAccent}
                            theme="light"
                            className="pc-qr-badge--overlap pc-qr-badge--overlap-light"
                        />
                    )}
                </div>

                <div className="pc-editorial-body">
                    {qrMatrix && (
                        <div
                            className="pc-qr-float-spacer"
                            style={{
                                width: `${bodyQrSize + 20}px`,
                                height: `${Math.round(bodyQrSize * 0.56)}px`
                            }}
                            aria-hidden="true"
                        />
                    )}
                    {showCategory && category && (
                        <div className="pc-editorial-kicker">
                            <span className="pc-kicker-bar" />
                            <span>{category}</span>
                        </div>
                    )}
                    {renderHeadline()}
                    {renderSummary()}
                </div>

                {showEditorialFooter && (
                    <div className="pc-editorial-footer">
                        {!qrMatrix && (
                            <span className="pc-editorial-cta">
                                {source ? `সংবাদ সূত্র: ${source}` : 'বাংলা সংবাদ সংগ্রাহক'}
                            </span>
                        )}
                        {showCta && <span className="pc-editorial-cta">{ctaText}</span>}
                    </div>
                )}
            </div>
        );
    }

    if (template === 'breaking-band') {
        return (
            <div
                className={`pc-canvas pc-tpl-breaking pc-ratio-${ratio.id}${summaryModifier}${qrModifier}`}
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
                    <div className="pc-media-clip-frame pc-breaking-media-frame">
                        {hasUsableImage ? (
                            <div className="pc-photo-box pc-photo-clip">
                                <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                            </div>
                        ) : (
                            <div className="pc-photo-fallback pc-photo-fallback--dark">
                                <span>{source || 'বাংলার খবর'}</span>
                            </div>
                        )}
                        <div className="pc-breaking-photo-accent" />
                    </div>
                    {qrMatrix && (
                        <PhotoCardQrBadge
                            matrix={qrMatrix}
                            size={bodyQrSize}
                            sourceName={source}
                            accentColor={safeAccent}
                            theme="dark"
                            className="pc-qr-badge--overlap pc-qr-badge--overlap-dark"
                        />
                    )}
                </div>

                <div className="pc-breaking-body">
                    {qrMatrix && (
                        <div
                            className="pc-qr-float-spacer"
                            style={{
                                width: `${bodyQrSize + 20}px`,
                                height: `${Math.round(bodyQrSize * 0.56)}px`
                            }}
                            aria-hidden="true"
                        />
                    )}
                    {renderHeadline()}
                    {renderSummary()}
                    {showCta && <p className="pc-breaking-cta">{ctaText}</p>}
                </div>

                <div className="pc-breaking-footer">
                    {renderBrandMark('light')}
                    {source && !qrMatrix && (
                        <span className="pc-breaking-source">সূত্র: {source}</span>
                    )}
                </div>
            </div>
        );
    }

    if (template === 'quote-card') {
        return (
            <div
                className={`pc-canvas pc-tpl-quote pc-ratio-${ratio.id}${summaryModifier}${qrModifier}`}
                style={canvasStyle}
            >
                {hasUsableImage && (
                    <div className="pc-quote-bg-photo pc-photo-clip" aria-hidden="true">
                        <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                    </div>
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
                        {source && !qrMatrix && (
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
                        {qrMatrix ? (
                            <>
                                <div className="pc-quote-footer-left">
                                    {renderBrandMark('light')}
                                    {showCta && <span className="pc-quote-cta">{ctaText}</span>}
                                </div>
                                <PhotoCardQrBadge
                                    matrix={qrMatrix}
                                    size={quoteQrSize}
                                    sourceName={source}
                                    accentColor={safeAccent}
                                    theme="dark"
                                />
                            </>
                        ) : (
                            <>
                                {renderBrandMark('light')}
                                {showCta && <span className="pc-quote-cta">{ctaText}</span>}
                            </>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // Default: 'tv-dark' (Jamuna TV / Somoy TV Full-Bleed style)
    return (
        <div
            className={`pc-canvas pc-tpl-tv-dark pc-ratio-${ratio.id}${summaryModifier}${qrModifier}`}
            style={canvasStyle}
        >
            {hasUsableImage ? (
                <div className="pc-tv-bg-photo pc-photo-clip">
                    <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                </div>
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
                    {qrMatrix && (
                        <PhotoCardQrBadge
                            matrix={qrMatrix}
                            size={tvQrSize}
                            sourceName={source}
                            accentColor={safeAccent}
                            theme="dark"
                        />
                    )}
                </div>

                <div className="pc-tv-footer">
                    {renderBrandMark('light')}
                    {source && !qrMatrix && (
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
    const { title = '', image, link = '', source = '', sourceColor = '#ed1c24', category = '', pubDate } = news || {};

    const modalRef = useRef<HTMLDivElement>(null);
    const previewStageRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragStateRef = useRef<{
        startX: number;
        startY: number;
        originPanX: number;
        originPanY: number;
    } | null>(null);
    const statusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [template, setTemplate] = useState(image ? 'tv-dark' : 'quote-card');
    const [ratioId, setRatioId] = useState('square');
    const [focalId, setFocalId] = useState('top');
    const [highlightEnabled, setHighlightEnabled] = useState(true);
    const [showCategory, setShowCategory] = useState(true);
    const [showSummary, setShowSummary] = useState(true);
    const [showCta, setShowCta] = useState(true);
    const [showQr, setShowQr] = useState(true);
    const [fullSummary, setFullSummary] = useState('');
    const [fullArticleBody, setFullArticleBody] = useState('');
    const [summaryProvider, setSummaryProvider] = useState<string | null>(null);
    const [summaryLoading, setSummaryLoading] = useState(false);
    const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
    const [imageBroken, setImageBroken] = useState(false);
    const [exportImageUrl, setExportImageUrl] = useState<string | null>(null);
    const [customImageUrl, setCustomImageUrl] = useState<string | null>(null);
    const [photoZoom, setPhotoZoom] = useState(1);
    const [photoPanX, setPhotoPanX] = useState(0);
    const [photoPanY, setPhotoPanY] = useState(0);
    const [isDraggingPhoto, setIsDraggingPhoto] = useState(false);
    const [customTitle, setCustomTitle] = useState<string | null>(null);
    const [customSummary, setCustomSummary] = useState<string | null>(null);
    const [customCategory, setCustomCategory] = useState<string | null>(null);
    const [isEditingText, setIsEditingText] = useState(false);
    const [caricatureStyle, setCaricatureStyle] = useState<CaricatureStyleId>('none');
    const [caricatureImageUrl, setCaricatureImageUrl] = useState<string | null>(null);
    const [caricatureLoading, setCaricatureLoading] = useState(false);
    const [smartFramingLoading, setSmartFramingLoading] = useState(false);
    const [smartFrameNote, setSmartFrameNote] = useState<string | null>(null);
    const caricatureCacheRef = useRef<Map<string, string>>(new Map());
    const imageDataUrlPromiseRef = useRef<Promise<string | null> | null>(null);
    const userModifiedPrefsRef = useRef(false);
    const latestPrefsRef = useRef<PhotoCardPrefs>({
        template: image ? 'tv-dark' : 'quote-card',
        ratioId: 'square',
        focalId: 'top',
        highlightEnabled: true,
        showCategory: true,
        showSummary: true,
        showCta: true,
        showQr: true
    });

    const articleKey = String(news?.id || news?.link || '');
    const inlineBody = news?.contentHtml || news?.content || news?.shortContent || '';
    const newsRef = useRef(news);
    newsRef.current = news;

    // Instant synchronous ratio-aware summary from already-available article text (0ms, never blocks)
    const ratioSummaryLimits = useMemo(
        () => getPhotoCardSummaryLimits(ratioId),
        [ratioId]
    );
    const availableBody = fullArticleBody.length > inlineBody.length ? fullArticleBody : inlineBody;

    const instantSummary = useMemo(() => {
        const prebuilt = typeof news?.summary === 'string' ? news.summary.trim() : '';
        if (availableBody.trim().length >= 50) {
            const richer = generateExtractiveSummary(availableBody, title, {
                maxChars: ratioSummaryLimits.maxChars,
                maxSentences: ratioSummaryLimits.maxSentences,
            });
            if (richer.length >= 25) return richer;
        }
        if (prebuilt.length >= 25) return prebuilt;
        return '';
    }, [news?.summary, availableBody, title, ratioSummaryLimits.maxChars, ratioSummaryLimits.maxSentences]);

    const activeSummary = fullSummary || instantSummary;
    const effectiveTitle = customTitle !== null ? customTitle : title;
    const effectiveSummary = customSummary !== null ? customSummary : activeSummary;
    const effectiveCategory = customCategory !== null ? customCategory : category;
    const hasCustomText = customTitle !== null || customSummary !== null || customCategory !== null;
    const hasCustomFraming = photoZoom !== 1 || photoPanX !== 0 || photoPanY !== 0;

    // Resolve full scraped article body once per article, then generate ratio-aware Local AI whole-article summary
    useEffect(() => {
        setFullSummary('');
        setSummaryProvider(null);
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
                      setFullSummary((prev) => prev || updated);
                  }
              })
            : () => {};

        // Safety timer guarantees the chip spinner can never hang indefinitely
        const spinnerTimeout = setTimeout(() => {
            if (!cancelled) {
                setSummaryLoading(false);
            }
        }, 12000);

        const resolveBestBody = async (): Promise<string> => {
            let body = inlineBody;
            if (body.trim().length < 280 && currentNews.id) {
                try {
                    const cachedArt = await getArticleById(currentNews.id);
                    const cachedBody = cachedArt?.contentHtml || cachedArt?.content || '';
                    if (cachedBody.trim().length > body.trim().length) {
                        body = cachedBody;
                    }
                } catch {
                    // Non-fatal
                }
            }
            if (body.trim().length < 280) {
                await requestFullArticleSummary(currentNews, {
                    signal: controller.signal,
                    priority: true,
                }).catch(() => '');
                if (!cancelled && currentNews.id) {
                    try {
                        const freshlyCached = await getArticleById(currentNews.id);
                        const freshBody = freshlyCached?.contentHtml || freshlyCached?.content || '';
                        if (freshBody.trim().length > body.trim().length) {
                            body = freshBody;
                        }
                    } catch {
                        // Non-fatal
                    }
                }
            }
            return body;
        };

        setSummaryLoading(true);
        (async () => {
            try {
                const bestBody = await resolveBestBody();
                if (cancelled) return;
                if (bestBody && bestBody.trim().length > inlineBody.trim().length) {
                    setFullArticleBody(bestBody);
                }

                const result = await summarizeWholeArticleLocally(
                    {
                        id: articleKey,
                        link: currentNews.link,
                        title,
                        content: bestBody || inlineBody,
                        summary: currentNews.summary,
                        source: currentNews.source,
                    },
                    {
                        preset: 'photo-card',
                        ratioId,
                        allowLocalLlm: true,
                        priority: true,
                        signal: controller.signal,
                        onOfflineReady: (offlineText) => {
                            if (!cancelled && offlineText) {
                                setFullSummary(offlineText);
                                setSummaryProvider('Offline Semantic QA');
                                setSummaryLoading(false);
                            }
                        },
                    }
                );

                if (!cancelled && result.summary) {
                    setFullSummary(result.summary);
                    setSummaryProvider(result.provider);
                }
            } catch {
                // Non-fatal: instantSummary remains displayed
            } finally {
                clearTimeout(spinnerTimeout);
                if (!cancelled) setSummaryLoading(false);
            }
        })();

        return () => {
            cancelled = true;
            clearTimeout(spinnerTimeout);
            controller.abort();
            unsub();
        };
    }, [articleKey, title, inlineBody, ratioId]);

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
                if (typeof saved.showQr === 'boolean') {
                    next.showQr = saved.showQr;
                    setShowQr(saved.showQr);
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
        setPhotoPanX(0);
        setPhotoPanY(0);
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

    const handleToggleQr = useCallback(() => {
        setShowQr((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ showQr: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const articleQrMatrix = useMemo(() => createQrMatrix(link), [link]);
    const activeQrMatrix = showQr ? articleQrMatrix : null;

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

    const hasUsableImage = Boolean(customImageUrl || (image && !imageBroken));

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
        setCustomImageUrl(null);
        setPhotoZoom(1);
        setPhotoPanX(0);
        setPhotoPanY(0);
        setCustomTitle(null);
        setCustomSummary(null);
        setCustomCategory(null);
        setFullArticleBody('');
        setIsEditingText(false);
        setCaricatureStyle('none');
        setCaricatureImageUrl(null);
        setCaricatureLoading(false);
        setSmartFrameNote(null);
        caricatureCacheRef.current.clear();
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

    // Generate & cache client-side caricature photo when caricature mode is enabled
    useEffect(() => {
        if (caricatureStyle === 'none' || !hasUsableImage) {
            setCaricatureLoading(false);
            return undefined;
        }

        let cancelled = false;
        const activeStyle = caricatureStyle;

        const run = async () => {
            let sourceUrl = customImageUrl || exportImageUrl;
            if (!sourceUrl && imageDataUrlPromiseRef.current) {
                sourceUrl = await Promise.race([
                    imageDataUrlPromiseRef.current,
                    new Promise<string | null>((resolve) => setTimeout(() => resolve(null), 6000))
                ]);
            }
            const finalSource = sourceUrl || image;
            if (cancelled || !finalSource) {
                if (!cancelled) setCaricatureLoading(false);
                return;
            }

            const cacheKey = `${finalSource.slice(0, 64)}|${finalSource.length}|${activeStyle}|${focalId}`;
            const cached = caricatureCacheRef.current.get(cacheKey);
            if (cached) {
                setCaricatureImageUrl(cached);
                setCaricatureLoading(false);
                return;
            }

            setCaricatureLoading(true);
            // Yield a frame so the loading spinner paints before Canvas pixel processing
            await new Promise((resolve) => setTimeout(resolve, 16));
            if (cancelled) return;

            try {
                const result = await generateCaricatureDataUrl(finalSource, {
                    style: activeStyle,
                    focalId
                });
                if (cancelled) return;
                if (result) {
                    caricatureCacheRef.current.set(cacheKey, result);
                    setCaricatureImageUrl(result);
                } else {
                    setCaricatureStyle('none');
                    flashStatus('error', 'এই ছবিটিকে ক্যারিকেচার করা যায়নি।');
                }
            } catch {
                if (!cancelled) {
                    setCaricatureStyle('none');
                    flashStatus('error', 'এই ছবিটিকে ক্যারিকেচার করা যায়নি।');
                }
            } finally {
                if (!cancelled) setCaricatureLoading(false);
            }
        };

        run();
        return () => {
            cancelled = true;
        };
    }, [caricatureStyle, customImageUrl, exportImageUrl, flashStatus, focalId, hasUsableImage, image]);

    const handleToggleCaricature = useCallback(() => {
        setCaricatureStyle((prev) => (prev === 'none' ? 'caricature' : 'none'));
    }, []);

    const loadCustomImageFile = useCallback(
        (file: File, successMessage: string) => {
            if (!file.type.startsWith('image/')) {
                flashStatus('error', 'অনুগ্রহ করে একটি বৈধ ছবি নির্বাচন করুন।');
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
                    setCustomImageUrl(reader.result);
                    setImageBroken(false);
                    setPhotoZoom(1);
                    setPhotoPanX(0);
                    setPhotoPanY(0);
                    setCaricatureImageUrl(null);
                    caricatureCacheRef.current.clear();
                    flashStatus('success', successMessage);
                } else {
                    flashStatus('error', 'ছবিটি পড়া যায়নি।');
                }
            };
            reader.onerror = () => {
                flashStatus('error', 'ছবিটি লোড করতে সমস্যা হয়েছে।');
            };
            reader.readAsDataURL(file);
        },
        [flashStatus]
    );

    const handlePhotoUploadChange = useCallback(
        (e: React.ChangeEvent<HTMLInputElement>) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
                loadCustomImageFile(file, 'নতুন ছবি যোগ করা হয়েছে!');
            }
        },
        [loadCustomImageFile]
    );

    const handleResetCustomPhoto = useCallback(() => {
        setCustomImageUrl(null);
        setPhotoZoom(1);
        setPhotoPanX(0);
        setPhotoPanY(0);
        setCaricatureImageUrl(null);
        caricatureCacheRef.current.clear();
        flashStatus('success', 'আসল ছবি ফিরিয়ে আনা হয়েছে।');
    }, [flashStatus]);

    const handleResetPhotoFraming = useCallback(() => {
        setPhotoZoom(1);
        setPhotoPanX(0);
        setPhotoPanY(0);
    }, []);

    const handleResetCustomText = useCallback(() => {
        setCustomTitle(null);
        setCustomSummary(null);
        setCustomCategory(null);
    }, []);

    // Global Ctrl+V paste handler for replacing the card photo from clipboard
    useEffect(() => {
        const onPaste = (e: ClipboardEvent) => {
            const items = e.clipboardData?.items;
            if (!items) return;
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (item.type?.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) {
                        e.preventDefault();
                        loadCustomImageFile(file, 'ক্লিপবোর্ড থেকে ছবি যোগ করা হয়েছে!');
                        return;
                    }
                }
            }
        };
        window.addEventListener('paste', onPaste);
        return () => window.removeEventListener('paste', onPaste);
    }, [loadCustomImageFile]);

    const handlePreviewPointerDown = useCallback(
        (e: React.PointerEvent<HTMLDivElement>) => {
            if (!hasUsableImage || e.button !== 0) return;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            dragStateRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                originPanX: photoPanX,
                originPanY: photoPanY
            };
            setIsDraggingPhoto(true);
        },
        [hasUsableImage, photoPanX, photoPanY]
    );

    const handlePreviewPointerMove = useCallback(
        (e: React.PointerEvent<HTMLDivElement>) => {
            const drag = dragStateRef.current;
            if (!drag) return;
            const safeScale = Math.max(0.15, previewScale);
            const dxCard = (e.clientX - drag.startX) / safeScale;
            const dyCard = (e.clientY - drag.startY) / safeScale;
            const nextPanX = Math.max(-50, Math.min(50, drag.originPanX + (dxCard / activeRatio.width) * 100));
            const nextPanY = Math.max(-50, Math.min(50, drag.originPanY + (dyCard / activeRatio.height) * 100));
            setPhotoPanX(Math.round(nextPanX * 10) / 10);
            setPhotoPanY(Math.round(nextPanY * 10) / 10);
        },
        [activeRatio.height, activeRatio.width, previewScale]
    );

    const handlePreviewPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragStateRef.current) return;
        dragStateRef.current = null;
        setIsDraggingPhoto(false);
        e.currentTarget.releasePointerCapture?.(e.pointerId);
    }, []);

    const captureCardBlob = useCallback(async (mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg'): Promise<Blob> => {
        if (document.fonts?.ready) {
            await document.fonts.ready;
        }

        // Wait for CORS-safe local data: URL so Canvas 2D never taints on cross-origin photos
        let safePhotoUrl =
            caricatureStyle !== 'none' && caricatureImageUrl
                ? caricatureImageUrl
                : customImageUrl || exportImageUrl;
        if (!safePhotoUrl && hasUsableImage && imageDataUrlPromiseRef.current) {
            safePhotoUrl = await Promise.race([
                imageDataUrlPromiseRef.current,
                new Promise<string | null>((resolve) => setTimeout(() => resolve(null), 6000))
            ]);
            if (caricatureStyle !== 'none' && safePhotoUrl) {
                const generated = await generateCaricatureDataUrl(safePhotoUrl, {
                    style: caricatureStyle,
                    focalId
                });
                if (generated) {
                    safePhotoUrl = generated;
                }
            }
        }

        const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('কার্ড তৈরি করতে সময় বেশি লেগেছে')), 12000)
        );

        const outputCanvas = await Promise.race([
            renderPhotoCardToCanvas({
                template,
                ratio: activeRatio,
                title: effectiveTitle,
                summary: effectiveSummary,
                showSummary,
                imageUrl: safePhotoUrl || image,
                hasUsableImage,
                focalId,
                photoZoom,
                photoPanX,
                photoPanY,
                source,
                sourceColor,
                category: effectiveCategory,
                formattedDate,
                highlightEnabled,
                showCategory,
                showCta,
                ctaText: DEFAULT_CTA_TEXT,
                articleUrl: link,
                showQr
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
        caricatureImageUrl,
        caricatureStyle,
        customImageUrl,
        effectiveCategory,
        effectiveSummary,
        effectiveTitle,
        exportImageUrl,
        focalId,
        formattedDate,
        hasUsableImage,
        highlightEnabled,
        image,
        photoPanX,
        photoPanY,
        photoZoom,
        showCategory,
        showCta,
        showQr,
        showSummary,
        source,
        sourceColor,
        template,
        link
    ]);

    const handleSmartAutoFrame = useCallback(async () => {
        const src = customImageUrl || exportImageUrl || image;
        if (!src || smartFramingLoading) return;
        setSmartFramingLoading(true);
        setSmartFrameNote(null);
        try {
            const safeSrc = customImageUrl || exportImageUrl || (await imageDataUrlPromiseRef.current) || src;
            const res = await detectSmartFrame(safeSrc);
            if (res) {
                setFocalId(res.focalId);
                setPhotoPanX(res.panX);
                setPhotoPanY(res.panY);
                if (photoZoom < 1.06 && (Math.abs(res.panX) > 4 || Math.abs(res.panY) > 4)) {
                    setPhotoZoom(1.1);
                }
                setSmartFrameNote(
                    res.faceCount > 0
                        ? `${res.faceCount}টি মুখ শনাক্ত করে ফ্রেম করা হয়েছে`
                        : 'মূল বিষয়বস্তু শনাক্ত করে ফ্রেম করা হয়েছে'
                );
            }
        } finally {
            setSmartFramingLoading(false);
        }
    }, [customImageUrl, exportImageUrl, image, photoZoom, smartFramingLoading]);

    const resolveArticleBodyForAi = useCallback(async (): Promise<string> => {
        let bestBody = availableBody;
        const currentNews = newsRef.current;
        if (bestBody.trim().length < 280 && currentNews?.id) {
            try {
                const cachedArt = await getArticleById(currentNews.id);
                const cachedBody = cachedArt?.contentHtml || cachedArt?.content || '';
                if (cachedBody.trim().length > bestBody.trim().length) {
                    bestBody = cachedBody;
                    setFullArticleBody(cachedBody);
                }
            } catch {
                // Non-fatal
            }
        }
        return bestBody;
    }, [availableBody]);

    const handleAiSummaryRefresh = useCallback(async () => {
        if (aiSummaryLoading) return;
        setAiSummaryLoading(true);
        try {
            const bestBody = await resolveArticleBodyForAi();
            const result = await summarizeWholeArticleLocally(
                {
                    id: articleKey,
                    link,
                    title,
                    content: bestBody,
                    summary: activeSummary,
                    source,
                },
                {
                    preset: 'photo-card',
                    ratioId: activeRatio.id,
                    allowLocalLlm: true,
                    forceRefresh: true,
                    priority: true,
                }
            );
            if (result.summary) {
                setCustomSummary(null);
                setFullSummary(result.summary);
                setSummaryProvider(result.provider);
                setShowSummary(true);
                flashStatus('success', `লোকাল AI মূল পয়েন্ট তৈরি হয়েছে (${result.provider})`);
            }
        } finally {
            setAiSummaryLoading(false);
        }
    }, [activeRatio.id, activeSummary, aiSummaryLoading, articleKey, flashStatus, link, resolveArticleBodyForAi, source, title]);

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

    const activeDisplayImageUrl =
        caricatureStyle !== 'none' && caricatureImageUrl
            ? caricatureImageUrl
            : customImageUrl || exportImageUrl || image;

    const cardProps = {
        template,
        ratio: activeRatio,
        title: effectiveTitle,
        summary: effectiveSummary,
        showSummary,
        imageUrl: activeDisplayImageUrl,
        hasUsableImage,
        focalCssValue: activeFocal.cssValue,
        photoZoom,
        photoPanX,
        photoPanY,
        source,
        sourceColor,
        category: effectiveCategory,
        formattedDate,
        highlightEnabled,
        showCategory,
        showCta,
        ctaText: DEFAULT_CTA_TEXT,
        qrMatrix: activeQrMatrix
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
                            className={`share-card-scaled-frame ${hasUsableImage ? 'is-pannable' : ''} ${isDraggingPhoto ? 'is-dragging' : ''}`}
                            style={{
                                width: `${scaledWidth}px`,
                                height: `${scaledHeight}px`
                            }}
                            onPointerDown={handlePreviewPointerDown}
                            onPointerMove={handlePreviewPointerMove}
                            onPointerUp={handlePreviewPointerUp}
                            onPointerCancel={handlePreviewPointerUp}
                            title={hasUsableImage ? 'ড্র্যাগ করে ছবির অবস্থান পরিবর্তন করুন' : undefined}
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
                        <p className="sc-stage-hint">
                            <Move size={12} />
                            <span>
                                {hasUsableImage
                                    ? 'ড্র্যাগ করে ছবি সরান • Ctrl+V দিয়ে নতুন ছবি পেস্ট করুন'
                                    : 'Ctrl+V দিয়ে ক্লিপবোর্ড থেকে ছবি পেস্ট করুন'}
                            </span>
                        </p>
                    </div>

                    {/* Controls Column */}
                    <div className="share-card-controls">
                        <div className="sc-controls-scroll">
                        {/* Template Picker */}
                        <div className="sc-control-group sc-section-card">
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
                                        <span className={`sc-template-swatch sc-swatch--${tpl.id}`} aria-hidden="true" />
                                        <span className="sc-template-text">
                                            <span className="sc-template-name">{tpl.label}</span>
                                            <span className="sc-template-desc">{tpl.description}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Aspect Ratio Picker */}
                        <div className="sc-control-group sc-section-card">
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

                        {/* Custom Photo Upload, Focal Point & Zoom */}
                        <div className="sc-control-group sc-section-card">
                            <div className="sc-control-label-row">
                                <span className="sc-control-label">ছবি ও ক্রপ</span>
                                <div className="sc-photo-action-btns">
                                    <input
                                        ref={fileInputRef}
                                        type="file"
                                        accept="image/*"
                                        className="sc-sr-only"
                                        onChange={handlePhotoUploadChange}
                                        aria-label="কাস্টম ছবি আপলোড"
                                    />
                                    <button
                                        type="button"
                                        className="sc-mini-btn"
                                        onClick={() => fileInputRef.current?.click()}
                                        title="ডিভাইস থেকে নতুন ছবি আপলোড করুন (বা Ctrl+V চাপুন)"
                                    >
                                        <Upload size={12} />
                                        <span>ছবি আপলোড</span>
                                    </button>
                                    {hasUsableImage && (
                                        <button
                                            type="button"
                                            className="sc-mini-btn sc-mini-btn--accent"
                                            onClick={handleSmartAutoFrame}
                                            disabled={smartFramingLoading}
                                            title="অন-ডিভাইস AI দিয়ে মুখ ও মূল বিষয়বস্তু স্বয়ংক্রিয়ভাবে ফ্রেম করুন"
                                        >
                                            {smartFramingLoading ? <Loader2 size={12} className="sc-spin" /> : <ScanFace size={12} />}
                                            <span>স্মার্ট ফ্রেম</span>
                                        </button>
                                    )}
                                    {customImageUrl && (
                                        <button
                                            type="button"
                                            className="sc-mini-btn sc-mini-btn--reset"
                                            onClick={handleResetCustomPhoto}
                                            title="আসল সংবাদ ছবিতে ফিরে যান"
                                        >
                                            <RotateCcw size={12} />
                                            <span>আসল ছবি</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                            {hasUsableImage && (
                                <>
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
                                    <div className="sc-zoom-row">
                                        <ZoomIn size={14} className="sc-zoom-icon" />
                                        <input
                                            type="range"
                                            min={1}
                                            max={2.5}
                                            step={0.05}
                                            value={photoZoom}
                                            onChange={(e) => setPhotoZoom(Number(e.target.value))}
                                            className="sc-zoom-slider"
                                            style={{
                                                '--zoom-pct': `${Math.round(((photoZoom - 1) / 1.5) * 100)}%`
                                            } as React.CSSProperties}
                                            aria-label="ছবির জুম"
                                        />
                                        <span className="sc-zoom-value">{Math.round(photoZoom * 100)}%</span>
                                        {hasCustomFraming && (
                                            <button
                                                type="button"
                                                className="sc-mini-btn sc-mini-btn--reset sc-mini-btn--icon"
                                                onClick={handleResetPhotoFraming}
                                                title="জুম ও অবস্থান রিসেট করুন"
                                                aria-label="জুম ও অবস্থান রিসেট"
                                            >
                                                <RotateCcw size={12} />
                                            </button>
                                        )}
                                    </div>
                                    {smartFrameNote && (
                                        <div className="sc-smart-frame-note" role="status">
                                            <Check size={13} />
                                            <span>{smartFrameNote}</span>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {/* Display Options */}
                        <div className="sc-control-group sc-section-card">
                            <span className="sc-control-label">প্রদর্শন অপশন</span>
                            <div className="sc-toggles">
                                <button
                                    type="button"
                                    aria-pressed={highlightEnabled}
                                    className={`sc-chip-toggle ${highlightEnabled ? 'active' : ''}`}
                                    onClick={handleToggleHighlight}
                                >
                                    <Sparkles size={13} />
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
                                        <Loader2 size={13} className="sc-spin" />
                                    ) : (
                                        <AlignLeft size={13} />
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
                                {articleQrMatrix && (
                                    <button
                                        type="button"
                                        aria-pressed={showQr}
                                        className={`sc-chip-toggle ${showQr ? 'active' : ''}`}
                                        onClick={handleToggleQr}
                                        title="মূল সংবাদের লিংকের কিউআর কোড দেখান"
                                    >
                                        <QrCode size={13} />
                                        <span>কিউআর কোড</span>
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Smart Tools */}
                        <div className="sc-control-group sc-section-card">
                            <span className="sc-control-label">টুলস ও সম্পাদনা</span>
                            <div className="sc-tools-grid">
                                <button
                                    type="button"
                                    className="sc-tool-btn sc-tool-btn--ai"
                                    onClick={handleAiSummaryRefresh}
                                    disabled={aiSummaryLoading}
                                    title="সম্পূর্ণ প্রতিবেদন থেকে লোকাল AI দিয়ে মূল পয়েন্ট তৈরি করুন (শিরোনাম অপরিবর্তিত থাকবে)"
                                >
                                    {aiSummaryLoading ? (
                                        <Loader2 size={14} className="sc-spin" />
                                    ) : (
                                        <Sparkles size={14} />
                                    )}
                                    <span>AI মূল পয়েন্ট</span>
                                </button>
                                {hasUsableImage && (
                                    <button
                                        type="button"
                                        aria-pressed={caricatureStyle !== 'none'}
                                        className={`sc-tool-btn sc-chip-caricature ${caricatureStyle !== 'none' ? 'active' : ''}`}
                                        onClick={handleToggleCaricature}
                                        disabled={caricatureLoading}
                                        title="স্যাটায়ার সংবাদের জন্য ছবিকে মজার ক্যারিকেচারে রূপান্তর করুন"
                                    >
                                        {caricatureLoading ? (
                                            <Loader2 size={14} className="sc-spin" />
                                        ) : (
                                            <Smile size={14} />
                                        )}
                                        <span>ক্যারিকেচার</span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    aria-pressed={isEditingText}
                                    className={`sc-tool-btn ${isEditingText || hasCustomText ? 'active' : ''}`}
                                    onClick={() => setIsEditingText((prev) => !prev)}
                                    title="শিরোনাম, সারাংশ বা ক্যাটাগরি সম্পাদনা করুন"
                                >
                                    <Pencil size={14} />
                                    <span>টেক্সট এডিট</span>
                                </button>
                            </div>
                        </div>

                        {/* Inline Text Editor Panel */}
                        {isEditingText && (
                            <div className="sc-control-group sc-text-editor-panel">
                                <div className="sc-control-label-row">
                                    <span className="sc-control-label">টেক্সট সম্পাদনা</span>
                                    {hasCustomText && (
                                        <button
                                            type="button"
                                            className="sc-mini-btn sc-mini-btn--reset"
                                            onClick={handleResetCustomText}
                                        >
                                            <RotateCcw size={12} />
                                            <span>রিসেট</span>
                                        </button>
                                    )}
                                </div>
                                <label className="sc-editor-field">
                                    <span className="sc-editor-field-label">শিরোনাম</span>
                                    <textarea
                                        rows={2}
                                        className="sc-editor-textarea"
                                        value={effectiveTitle}
                                        onChange={(e) => setCustomTitle(e.target.value)}
                                        placeholder="ফটো কার্ডের শিরোনাম লিখুন..."
                                    />
                                </label>
                                <div className="sc-editor-field">
                                    <div className="sc-editor-label-row">
                                        <label htmlFor="sc-summary-textarea" className="sc-editor-field-label">সারাংশ</label>
                                        {summaryProvider && customSummary === null && (
                                            <span className="sc-summary-provider-tag">{summaryProvider}</span>
                                        )}
                                    </div>
                                    <textarea
                                        id="sc-summary-textarea"
                                        rows={3}
                                        className="sc-editor-textarea"
                                        value={effectiveSummary}
                                        onChange={(e) => {
                                            setCustomSummary(e.target.value);
                                            if (!showSummary && e.target.value.trim()) {
                                                setShowSummary(true);
                                            }
                                        }}
                                        placeholder="সংক্ষিপ্ত সারাংশ বা স্যাটায়ার ক্যাপশন..."
                                    />
                                </div>
                                <label className="sc-editor-field">
                                    <span className="sc-editor-field-label">ক্যাটাগরি / ট্যাগ</span>
                                    <input
                                        type="text"
                                        className="sc-editor-input"
                                        value={effectiveCategory}
                                        onChange={(e) => setCustomCategory(e.target.value)}
                                        placeholder="যেমন: ব্যঙ্গসংবাদ, ব্রেকিং..."
                                    />
                                </label>
                            </div>
                        )}

                        {/* Caricature Style Picker (shown when Caricature mode is active) */}
                        {hasUsableImage && caricatureStyle !== 'none' && (
                            <div className="sc-control-group sc-caricature-panel">
                                <span className="sc-control-label">ক্যারিকেচার স্টাইল (স্যাটায়ার)</span>
                                <div
                                    className="sc-segmented"
                                    role="radiogroup"
                                    aria-label="ক্যারিকেচার স্টাইল"
                                >
                                    {CARICATURE_STYLES.map((styleOpt) => (
                                        <button
                                            key={styleOpt.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={caricatureStyle === styleOpt.id}
                                            className={`sc-seg-btn ${caricatureStyle === styleOpt.id ? 'active' : ''}`}
                                            onClick={() => setCaricatureStyle(styleOpt.id)}
                                            disabled={caricatureLoading}
                                            title={styleOpt.description}
                                        >
                                            {styleOpt.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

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
                        </div>

                        {/* Sticky Export Actions Footer */}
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
