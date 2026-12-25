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
    Upload,
    RotateCcw,
    ZoomIn,
    Move,
    QrCode,
    ScanFace,
    FileText
} from 'lucide-react';
import { detectSmartFrame } from '../utils/smartFraming';
import { loadLocalAiConfig } from '../services/localAi/config';
import {
    getPhotoCardSummaryLimits,
    suggestPhotoCardCopy,
    summarizeWholeArticleLocally,
} from '../services/localAi/aiFeatures';
import {
    describeOrOcrImageLocally,
    extractPhotoCardPresets,
} from '../services/localAi/intelligenceFeatures';
import {
    createQrMatrix,
    getQrQualityWarning,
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
    PHOTO_CARD_ACCENT_PRESETS,
    HIGHLIGHT_STYLES,
    PHOTO_MOODS,
    QR_PLACEMENTS,
    ASPECT_RATIOS,
    FOCAL_POSITIONS,
    EXPORT_FORMATS,
    DEFAULT_BRAND_NAME,
    type ExportFormatId,
    type HighlightStyleId,
    type PhotoMoodId,
    type QrPlacementId,
    parseHeadlineSegments,
    getHeadlineFontSize,
    getSummaryFontSize,
    getPhotoFrameHeightRatio,
    getPhotoMoodFilter,
    getContrastInk,
    hexToRgba,
    extractKeyPoints,
    resolveFocalPosition,
    clampPhotoPan,
    getMinimumZoomForPan,
    buildSocialCaption,
    fastContentHash,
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
    highlightStyle: HighlightStyleId;
    photoMood: PhotoMoodId;
    qrPlacement: QrPlacementId;
    headlineScale: number;
    showCategory: boolean;
    showSummary: boolean;
    showCta: boolean;
    showQr: boolean;
    showBrand: boolean;
    brandName: string;
    ctaText: string;
    accentColorOverride: string;
    exportFormat: ExportFormatId;
    exportQuality: number;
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
    photoMood: PhotoMoodId;
    source: string;
    sourceColor: string;
    category: string;
    formattedDate: string;
    highlightEnabled: boolean;
    highlightStyle: HighlightStyleId;
    qrPlacement: QrPlacementId;
    headlineScale: number;
    showCategory: boolean;
    showCta: boolean;
    ctaText: string;
    showBrand: boolean;
    brandName: string;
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

function TemplateWireframe({ templateId }: { templateId: string }) {
    return (
        <span className={`sc-wf sc-wf--${templateId}`} aria-hidden="true">
            {templateId === 'tv-dark' && (
                <>
                    <span className="sc-wf-pill sc-wf-pill--accent" />
                    <span className="sc-wf-lines">
                        <span className="sc-wf-line sc-wf-line--yellow" />
                        <span className="sc-wf-line sc-wf-line--light" />
                    </span>
                    <span className="sc-wf-bar sc-wf-bar--accent" />
                </>
            )}
            {templateId === 'editorial-light' && (
                <>
                    <span className="sc-wf-bar sc-wf-bar--accent sc-wf-bar--top" />
                    <span className="sc-wf-media sc-wf-media--light" />
                    <span className="sc-wf-lines">
                        <span className="sc-wf-line sc-wf-line--dark" />
                        <span className="sc-wf-line sc-wf-line--muted" />
                    </span>
                </>
            )}
            {templateId === 'breaking-band' && (
                <>
                    <span className="sc-wf-pill sc-wf-pill--accent" />
                    <span className="sc-wf-media sc-wf-media--dark" />
                    <span className="sc-wf-lines">
                        <span className="sc-wf-line sc-wf-line--yellow" />
                    </span>
                    <span className="sc-wf-bar sc-wf-bar--accent sc-wf-bar--thick" />
                </>
            )}
            {templateId === 'quote-card' && (
                <span className="sc-wf-quote-box">
                    <span className="sc-wf-quote-mark">“</span>
                    <span className="sc-wf-line sc-wf-line--yellow sc-wf-line--center" />
                    <span className="sc-wf-line sc-wf-line--light sc-wf-line--center sc-wf-line--short" />
                </span>
            )}
            {templateId === 'split-magazine' && (
                <>
                    <span className="sc-wf-split-top" />
                    <span className="sc-wf-split-accent" />
                    <span className="sc-wf-split-bot">
                        <span className="sc-wf-line sc-wf-line--light" />
                        <span className="sc-wf-line sc-wf-line--yellow sc-wf-line--short" />
                    </span>
                </>
            )}
            {templateId === 'glass-overlay' && (
                <>
                    <span className="sc-wf-glass-sheet">
                        <span className="sc-wf-line sc-wf-line--yellow" />
                        <span className="sc-wf-line sc-wf-line--light sc-wf-line--short" />
                    </span>
                </>
            )}
            {templateId === 'key-points' && (
                <>
                    <span className="sc-wf-kp-head" />
                    <span className="sc-wf-kp-row" />
                    <span className="sc-wf-kp-row" />
                    <span className="sc-wf-kp-row" />
                </>
            )}
        </span>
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
    photoMood,
    source,
    sourceColor,
    category,
    formattedDate,
    highlightEnabled,
    highlightStyle,
    qrPlacement,
    headlineScale,
    showCategory,
    showCta,
    ctaText,
    showBrand,
    brandName,
    qrMatrix
}: PhotoCardSurfaceProps) {
    const trimmedSummary = showSummary ? (summary || '').trim() : '';
    const hasSummary = trimmedSummary.length > 0;
    const trimmedBrand = brandName.trim() || DEFAULT_BRAND_NAME;

    const headlineSegments = useMemo(
        () => parseHeadlineSegments(title, highlightEnabled),
        [title, highlightEnabled]
    );

    const headlineFontSize = useMemo(
        () => getHeadlineFontSize(title, template, ratio.id, hasSummary, headlineScale),
        [title, template, ratio.id, hasSummary, headlineScale]
    );

    const summaryFontSize = useMemo(
        () => getSummaryFontSize(template, ratio.id),
        [template, ratio.id]
    );

    const safeAccent = sourceColor || '#dc2626';
    const accentInk = getContrastInk(safeAccent);
    const moodFilter = getPhotoMoodFilter(photoMood);
    const safePanX = clampPhotoPan(photoPanX, photoZoom);
    const safePanY = clampPhotoPan(photoPanY, photoZoom);
    const hasPhotoTransform = photoZoom !== 1 || safePanX !== 0 || safePanY !== 0;
    const photoStyle: React.CSSProperties | undefined = hasUsableImage
        ? {
              backgroundImage: `url("${escapeCssUrl(imageUrl || '')}")`,
              backgroundSize: 'cover',
              backgroundPosition: focalCssValue,
              backgroundRepeat: 'no-repeat',
              filter: moodFilter !== 'none' ? moodFilter : undefined,
              transform: hasPhotoTransform
                  ? `translate(${safePanX}%, ${safePanY}%) scale(${photoZoom})`
                  : undefined,
              transformOrigin: 'center center'
          }
        : undefined;

    const hlModifier = highlightEnabled ? ` pc-hl-${highlightStyle}` : '';
    const renderHeadline = () => (
        <h2
            className={`pc-headline${hlModifier}`}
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

    const renderBrandMark = (variant = 'light') =>
        showBrand ? (
            <div className={`pc-brand pc-brand--${variant}`}>
                <img
                    src="/icon.png"
                    alt=""
                    className="pc-brand-icon"
                    aria-hidden="true"
                />
                <span className="pc-brand-name">{trimmedBrand}</span>
            </div>
        ) : null;

    const renderSummary = () =>
        hasSummary ? (
            <p className="pc-summary" style={{ fontSize: `${summaryFontSize}px` }}>
                {trimmedSummary}
            </p>
        ) : null;

    const summaryModifier = hasSummary ? ' pc-has-summary' : '';
    const qrModifier = qrMatrix ? ' pc-has-qr' : '';
    const qrFooterModifier = qrMatrix && qrPlacement === 'footer' ? ' pc-qr-footer' : '';
    const isLargeQrRatio = ratio.id === 'landscape' || ratio.id === 'story';
    const tvQrSize = isLargeQrRatio ? 100 : 92;
    const bodyQrSize = isLargeQrRatio ? 98 : 90;
    const quoteQrSize = isLargeQrRatio ? 92 : 84;

    const canvasStyle = {
        width: `${ratio.width}px`,
        height: `${ratio.height}px`,
        '--pc-accent': safeAccent,
        '--pc-accent-ink': accentInk,
        '--pc-accent-glow': hexToRgba(safeAccent, 0.24)
    } as React.CSSProperties;

    if (template === 'editorial-light') {
        const useFooterQr = Boolean(qrMatrix && qrPlacement === 'footer');
        const useCornerQr = Boolean(qrMatrix && !useFooterQr);
        const showEditorialFooter = !qrMatrix || showCta || useFooterQr;
        return (
            <div
                className={`pc-canvas pc-tpl-editorial pc-ratio-${ratio.id}${summaryModifier}${qrModifier}${qrFooterModifier}`}
                style={canvasStyle}
            >
                <div className="pc-editorial-top-rule" />
                <div className="pc-editorial-header">
                    {renderBrandMark('dark')}
                    <span className="pc-editorial-date">{formattedDate}</span>
                </div>
                <div className="pc-editorial-double-rule" aria-hidden="true" />

                <div className="pc-editorial-media-wrap">
                    <div className="pc-media-clip-frame pc-editorial-media-frame">
                        {hasUsableImage ? (
                            <div className="pc-photo-box pc-photo-clip">
                                <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                            </div>
                        ) : (
                            <div className="pc-photo-fallback pc-photo-fallback--light">
                                <span>{source || trimmedBrand}</span>
                            </div>
                        )}
                    </div>
                    {useCornerQr && qrMatrix && (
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
                    {useCornerQr && qrMatrix && (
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
                    <div className={`pc-editorial-footer${useFooterQr ? ' pc-editorial-footer--qr' : ''}`}>
                        {!qrMatrix && (
                            <span className="pc-editorial-cta">
                                {source ? `সংবাদ সূত্র: ${source}` : 'বাংলা সংবাদ সংগ্রাহক'}
                            </span>
                        )}
                        {showCta && <span className="pc-editorial-cta">{ctaText}</span>}
                        {useFooterQr && qrMatrix && (
                            <PhotoCardQrBadge
                                matrix={qrMatrix}
                                size={72}
                                sourceName={source}
                                accentColor={safeAccent}
                                theme="light"
                            />
                        )}
                    </div>
                )}
            </div>
        );
    }

    if (template === 'breaking-band') {
        const useFooterQr = Boolean(qrMatrix && qrPlacement === 'footer');
        const useCornerQr = Boolean(qrMatrix && !useFooterQr);
        return (
            <div
                className={`pc-canvas pc-tpl-breaking pc-ratio-${ratio.id}${summaryModifier}${qrModifier}${qrFooterModifier}`}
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
                                <span>{source || trimmedBrand}</span>
                            </div>
                        )}
                        <div className="pc-breaking-photo-accent" />
                    </div>
                    {useCornerQr && qrMatrix && (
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
                    {useCornerQr && qrMatrix && (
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

                <div className={`pc-breaking-footer${useFooterQr ? ' pc-breaking-footer--qr' : ''}`}>
                    {renderBrandMark(accentInk === '#0f172a' ? 'dark' : 'light')}
                    {useFooterQr && qrMatrix ? (
                        <PhotoCardQrBadge
                            matrix={qrMatrix}
                            size={68}
                            sourceName={source}
                            accentColor={safeAccent}
                            theme="dark"
                        />
                    ) : (
                        source && !qrMatrix && (
                            <span className="pc-breaking-source">সূত্র: {source}</span>
                        )
                    )}
                </div>
            </div>
        );
    }

    if (template === 'split-magazine') {
        const isLandscape = ratio.id === 'landscape';
        return (
            <div
                className={`pc-canvas pc-tpl-split pc-ratio-${ratio.id}${summaryModifier}${qrModifier}`}
                style={canvasStyle}
            >
                <div className="pc-split-media">
                    {hasUsableImage ? (
                        <div className="pc-photo-box pc-photo-clip">
                            <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                        </div>
                    ) : (
                        <div className="pc-photo-fallback pc-photo-fallback--dark">
                            <span>{source || trimmedBrand}</span>
                        </div>
                    )}
                </div>
                <div className="pc-split-divider" aria-hidden="true" />
                <div className="pc-split-panel">
                    <div className="pc-split-glow" aria-hidden="true" />
                    <div className="pc-split-topbar">
                        <span className="pc-split-badge">
                            {showCategory && category ? category : 'বিশেষ প্রতিবেদন'}
                        </span>
                        <span className="pc-split-date">{formattedDate}</span>
                    </div>
                    <div className="pc-split-content">
                        {renderHeadline()}
                        {renderSummary()}
                        {showCta && <p className="pc-split-cta">{ctaText}</p>}
                    </div>
                    <div className="pc-split-footer">
                        {renderBrandMark('light')}
                        {qrMatrix ? (
                            <PhotoCardQrBadge
                                matrix={qrMatrix}
                                size={isLandscape ? 78 : 80}
                                sourceName={source}
                                accentColor={safeAccent}
                                theme="dark"
                            />
                        ) : (
                            source && <span className="pc-split-source">সূত্র: {source}</span>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    if (template === 'glass-overlay') {
        return (
            <div
                className={`pc-canvas pc-tpl-glass pc-ratio-${ratio.id}${summaryModifier}${qrModifier}`}
                style={canvasStyle}
            >
                {hasUsableImage ? (
                    <div className="pc-tv-bg-photo pc-photo-clip">
                        <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                    </div>
                ) : (
                    <div className="pc-tv-bg-fallback" />
                )}
                <div className="pc-glass-top-scrim" aria-hidden="true" />
                <div className="pc-glass-topbar">
                    <span className="pc-glass-badge">
                        {showCategory && category ? category : 'সংবাদ'}
                    </span>
                    <span className="pc-glass-date">{formattedDate}</span>
                </div>
                <div className="pc-glass-sheet-wrap">
                    <div className="pc-glass-sheet">
                        <div className="pc-glass-sheet-col">
                            {renderHeadline()}
                            {renderSummary()}
                            {showCta && <p className="pc-glass-cta">{ctaText}</p>}
                            <div className="pc-glass-footer">
                                {renderBrandMark('light')}
                                {source && !qrMatrix && (
                                    <span className="pc-glass-source">সূত্র: {source}</span>
                                )}
                            </div>
                        </div>
                        {qrMatrix && (
                            <PhotoCardQrBadge
                                matrix={qrMatrix}
                                size={isLargeQrRatio ? 92 : 84}
                                sourceName={source}
                                accentColor={safeAccent}
                                theme="dark"
                            />
                        )}
                    </div>
                </div>
            </div>
        );
    }

    if (template === 'key-points') {
        const points = extractKeyPoints(trimmedSummary || title, 3);
        const bnDigits = ['০', '১', '২', '৩'];
        return (
            <div
                className={`pc-canvas pc-tpl-keypoints pc-ratio-${ratio.id}${qrModifier}`}
                style={canvasStyle}
            >
                <div className="pc-kp-banner">
                    {hasUsableImage ? (
                        <div className="pc-tv-bg-photo pc-photo-clip">
                            <div className="pc-photo-layer" data-pc-photo="true" style={photoStyle} />
                        </div>
                    ) : (
                        <div className="pc-tv-bg-fallback" />
                    )}
                    <div className="pc-kp-banner-scrim" aria-hidden="true" />
                    <div className="pc-kp-topbar">
                        <span className="pc-kp-badge">
                            {showCategory && category ? `${category} • মূল পয়েন্ট` : 'একনজরে মূল পয়েন্ট'}
                        </span>
                        <span className="pc-kp-date">{formattedDate}</span>
                    </div>
                    <div className="pc-kp-headline-wrap">{renderHeadline()}</div>
                </div>
                <div className="pc-kp-list">
                    {points.map((pt, idx) => (
                        <div key={idx} className="pc-kp-item">
                            <span className="pc-kp-num">{bnDigits[idx + 1] || idx + 1}</span>
                            <p className="pc-kp-text" style={{ fontSize: `${summaryFontSize}px` }}>
                                {pt}
                            </p>
                        </div>
                    ))}
                </div>
                <div className="pc-kp-footer">
                    {renderBrandMark('light')}
                    {qrMatrix ? (
                        <PhotoCardQrBadge
                            matrix={qrMatrix}
                            size={72}
                            sourceName={source}
                            accentColor={safeAccent}
                            theme="dark"
                        />
                    ) : (
                        source && <span className="pc-kp-source">সূত্র: {source}</span>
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
                <div className="pc-quote-watermark" aria-hidden="true">“</div>
                <div className="pc-quote-frame">
                    <span className="pc-corner-bracket pc-cb-tl" aria-hidden="true" />
                    <span className="pc-corner-bracket pc-cb-tr" aria-hidden="true" />
                    <span className="pc-corner-bracket pc-cb-bl" aria-hidden="true" />
                    <span className="pc-corner-bracket pc-cb-br" aria-hidden="true" />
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
            <div className="pc-tv-vignette" aria-hidden="true" />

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
    const previewFrameRef = useRef<HTMLDivElement>(null);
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
    const [highlightStyle, setHighlightStyle] = useState<HighlightStyleId>('color');
    const [photoMood, setPhotoMood] = useState<PhotoMoodId>('natural');
    const [qrPlacement, setQrPlacement] = useState<QrPlacementId>('auto');
    const [headlineScale, setHeadlineScale] = useState(0);
    const [showSafeZoneGuide, setShowSafeZoneGuide] = useState(false);
    const [activeStudioTab, setActiveStudioTab] = useState<'design' | 'photo' | 'export'>('design');
    const [showCategory, setShowCategory] = useState(true);
    const [showSummary, setShowSummary] = useState(true);
    const [showCta, setShowCta] = useState(true);
    const [showQr, setShowQr] = useState(true);
    const [showBrand, setShowBrand] = useState(true);
    const [brandName, setBrandName] = useState(DEFAULT_BRAND_NAME);
    const [ctaText, setCtaText] = useState(DEFAULT_CTA_TEXT);
    const [accentColorOverride, setAccentColorOverride] = useState('');
    const [exportFormat, setExportFormat] = useState<ExportFormatId>('jpg');
    const [exportQuality, setExportQuality] = useState(0.96);
    const [imageNaturalDims, setImageNaturalDims] = useState<{ width: number; height: number } | null>(null);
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
    const [caricatureStyle, setCaricatureStyle] = useState<CaricatureStyleId>('none');
    const [caricatureImageUrl, setCaricatureImageUrl] = useState<string | null>(null);
    const [caricatureLoading, setCaricatureLoading] = useState(false);
    const [smartFramingLoading, setSmartFramingLoading] = useState(false);
    const [smartFrameNote, setSmartFrameNote] = useState<string | null>(null);
    const caricatureCacheRef = useRef<Map<string, string>>(new Map());
    const imageDataUrlPromiseRef = useRef<Promise<string | null> | null>(null);
    const userModifiedPrefsRef = useRef(false);
    const userModifiedFramingRef = useRef(false);
    const autoFramedKeyRef = useRef<string | null>(null);
    const latestPrefsRef = useRef<PhotoCardPrefs>({
        template: image ? 'tv-dark' : 'quote-card',
        ratioId: 'square',
        focalId: 'top',
        highlightEnabled: true,
        highlightStyle: 'color',
        photoMood: 'natural',
        qrPlacement: 'auto',
        headlineScale: 0,
        showCategory: true,
        showSummary: true,
        showCta: true,
        showQr: true,
        showBrand: true,
        brandName: DEFAULT_BRAND_NAME,
        ctaText: DEFAULT_CTA_TEXT,
        accentColorOverride: '',
        exportFormat: 'jpg',
        exportQuality: 0.96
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
                const validHlStyles = new Set(HIGHLIGHT_STYLES.map((h) => h.id));
                if (typeof saved.highlightStyle === 'string' && validHlStyles.has(saved.highlightStyle as HighlightStyleId)) {
                    next.highlightStyle = saved.highlightStyle as HighlightStyleId;
                    setHighlightStyle(saved.highlightStyle as HighlightStyleId);
                }
                const validMoods = new Set(PHOTO_MOODS.map((m) => m.id));
                if (typeof saved.photoMood === 'string' && validMoods.has(saved.photoMood as PhotoMoodId)) {
                    next.photoMood = saved.photoMood as PhotoMoodId;
                    setPhotoMood(saved.photoMood as PhotoMoodId);
                }
                const validPlacements = new Set(QR_PLACEMENTS.map((p) => p.id));
                if (typeof saved.qrPlacement === 'string' && validPlacements.has(saved.qrPlacement as QrPlacementId)) {
                    next.qrPlacement = saved.qrPlacement as QrPlacementId;
                    setQrPlacement(saved.qrPlacement as QrPlacementId);
                }
                if (typeof saved.headlineScale === 'number' && saved.headlineScale >= -4 && saved.headlineScale <= 6) {
                    next.headlineScale = saved.headlineScale;
                    setHeadlineScale(saved.headlineScale);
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
                if (typeof saved.showBrand === 'boolean') {
                    next.showBrand = saved.showBrand;
                    setShowBrand(saved.showBrand);
                }
                if (typeof saved.brandName === 'string' && saved.brandName.trim()) {
                    next.brandName = saved.brandName;
                    setBrandName(saved.brandName);
                }
                if (typeof saved.ctaText === 'string') {
                    next.ctaText = saved.ctaText;
                    setCtaText(saved.ctaText);
                }
                if (typeof saved.accentColorOverride === 'string') {
                    next.accentColorOverride = saved.accentColorOverride;
                    setAccentColorOverride(saved.accentColorOverride);
                }
                const validFormats = new Set(EXPORT_FORMATS.map((f) => f.id));
                if (typeof saved.exportFormat === 'string' && validFormats.has(saved.exportFormat as ExportFormatId)) {
                    next.exportFormat = saved.exportFormat as ExportFormatId;
                    setExportFormat(saved.exportFormat as ExportFormatId);
                }
                if (typeof saved.exportQuality === 'number' && saved.exportQuality >= 0.5 && saved.exportQuality <= 1) {
                    next.exportQuality = saved.exportQuality;
                    setExportQuality(saved.exportQuality);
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
        userModifiedFramingRef.current = true;
        setFocalId(nextFocalId);
        setPhotoPanX(0);
        setPhotoPanY(0);
        persistPhotoCardPrefs({ focalId: nextFocalId });
    }, [persistPhotoCardPrefs]);

    const handleZoomChange = useCallback((nextZoom: number) => {
        const clampedZoom = Math.round(Math.max(1, Math.min(2.5, nextZoom)) * 100) / 100;
        userModifiedFramingRef.current = true;
        setPhotoZoom(clampedZoom);
        setPhotoPanX((prev) => clampPhotoPan(prev, clampedZoom));
        setPhotoPanY((prev) => clampPhotoPan(prev, clampedZoom));
    }, []);

    const handleToggleHighlight = useCallback(() => {
        setHighlightEnabled((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ highlightEnabled: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const handleHighlightStyleChange = useCallback((nextStyle: HighlightStyleId) => {
        setHighlightStyle(nextStyle);
        persistPhotoCardPrefs({ highlightStyle: nextStyle });
    }, [persistPhotoCardPrefs]);

    const handlePhotoMoodChange = useCallback((nextMood: PhotoMoodId) => {
        setPhotoMood(nextMood);
        persistPhotoCardPrefs({ photoMood: nextMood });
    }, [persistPhotoCardPrefs]);

    const handleQrPlacementChange = useCallback((nextPlacement: QrPlacementId) => {
        setQrPlacement(nextPlacement);
        persistPhotoCardPrefs({ qrPlacement: nextPlacement });
    }, [persistPhotoCardPrefs]);

    const handleHeadlineScaleChange = useCallback((nextScale: number) => {
        const clamped = Math.max(-4, Math.min(6, nextScale));
        setHeadlineScale(clamped);
        persistPhotoCardPrefs({ headlineScale: clamped });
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

    const handleToggleBrand = useCallback(() => {
        setShowBrand((prev) => {
            const next = !prev;
            persistPhotoCardPrefs({ showBrand: next });
            return next;
        });
    }, [persistPhotoCardPrefs]);

    const handleBrandNameChange = useCallback((val: string) => {
        setBrandName(val);
        persistPhotoCardPrefs({ brandName: val });
    }, [persistPhotoCardPrefs]);

    const handleCtaTextChange = useCallback((val: string) => {
        setCtaText(val);
        persistPhotoCardPrefs({ ctaText: val });
    }, [persistPhotoCardPrefs]);

    const handleAccentColorChange = useCallback((val: string) => {
        setAccentColorOverride(val);
        persistPhotoCardPrefs({ accentColorOverride: val });
    }, [persistPhotoCardPrefs]);

    const handleExportFormatChange = useCallback((nextFormat: ExportFormatId) => {
        setExportFormat(nextFormat);
        persistPhotoCardPrefs({ exportFormat: nextFormat });
    }, [persistPhotoCardPrefs]);

    const handleExportQualityChange = useCallback((nextQuality: number) => {
        const clamped = Math.max(0.5, Math.min(1, nextQuality));
        setExportQuality(clamped);
        persistPhotoCardPrefs({ exportQuality: clamped });
    }, [persistPhotoCardPrefs]);

    const articleQrMatrix = useMemo(() => createQrMatrix(link), [link]);
    const activeQrMatrix = showQr ? articleQrMatrix : null;
    const qrWarning = useMemo(
        () => (showQr ? getQrQualityWarning(articleQrMatrix, ratioId) : null),
        [articleQrMatrix, ratioId, showQr]
    );
    const activeExportFormat = useMemo(
        () => EXPORT_FORMATS.find((f) => f.id === exportFormat) || EXPORT_FORMATS[0],
        [exportFormat]
    );
    const effectiveAccentColor = accentColorOverride.trim() || sourceColor || '#dc2626';
    const effectiveCtaText = ctaText.trim() || DEFAULT_CTA_TEXT;

    const [previewScale, setPreviewScale] = useState(0.65);
    const [exportingAction, setExportingAction] = useState<'download' | 'copy' | 'share' | 'caption' | null>(null);
    const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    useModalFocusTrap(true, modalRef, onClose);

    const activeRatio = useMemo(
        () => ASPECT_RATIOS.find((r) => r.id === ratioId) || ASPECT_RATIOS[0],
        [ratioId]
    );

    const activeFocal = useMemo(
        () => resolveFocalPosition(focalId),
        [focalId]
    );

    const hasUsableImage = Boolean(customImageUrl || (image && !imageBroken));
    const isLowResImage = Boolean(
        hasUsableImage && imageNaturalDims && imageNaturalDims.width > 0 && imageNaturalDims.width < 600
    );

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
        setCaricatureStyle('none');
        setCaricatureImageUrl(null);
        setCaricatureLoading(false);
        setSmartFrameNote(null);
        setImageNaturalDims(null);
        userModifiedFramingRef.current = false;
        autoFramedKeyRef.current = null;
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
            if (!cancelled) {
                setImageBroken(false);
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setImageNaturalDims({ width: img.naturalWidth, height: img.naturalHeight });
                }
            }
        };
        img.onerror = () => {
            // Retry without crossOrigin in case CDN blocks anonymous CORS header
            const fallbackImg = new window.Image();
            fallbackImg.onload = () => {
                if (!cancelled) {
                    setImageBroken(false);
                    if (fallbackImg.naturalWidth > 0 && fallbackImg.naturalHeight > 0) {
                        setImageNaturalDims({ width: fallbackImg.naturalWidth, height: fallbackImg.naturalHeight });
                    }
                }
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

    // Auto-run Smart Face/Subject Framing when enabled in Local AI Settings (default true)
    useEffect(() => {
        const frameKey = `${articleKey}|${customImageUrl || exportImageUrl || ''}`;
        if (!hasUsableImage || (!customImageUrl && !exportImageUrl) || autoFramedKeyRef.current === frameKey) {
            return undefined;
        }
        let cancelled = false;
        (async () => {
            try {
                const cfg = await loadLocalAiConfig();
                if (cancelled || !cfg.autoSmartFramePhotoCards || userModifiedFramingRef.current) {
                    return;
                }
                autoFramedKeyRef.current = frameKey;
                const safeSrc = customImageUrl || exportImageUrl;
                if (!safeSrc) return;
                const res = await detectSmartFrame(safeSrc);
                if (cancelled || !res || userModifiedFramingRef.current || res.confidence < 0.45) {
                    return;
                }
                const neededZoom = getMinimumZoomForPan(res.panX, res.panY, 2.5);
                const nextZoom = Math.max(1, neededZoom);
                setFocalId(res.focalId);
                setPhotoZoom(nextZoom);
                setPhotoPanX(clampPhotoPan(res.panX, nextZoom));
                setPhotoPanY(clampPhotoPan(res.panY, nextZoom));
                setSmartFrameNote(
                    res.faceCount > 0
                        ? `স্বয়ংক্রিয়ভাবে ${res.faceCount}টি মুখ শনাক্ত করে ফ্রেম করা হয়েছে`
                        : 'স্বয়ংক্রিয়ভাবে মূল বিষয়বস্তু ফ্রেম করা হয়েছে'
                );
            } catch {
                // Non-fatal: keep default focal crop
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [articleKey, customImageUrl, exportImageUrl, hasUsableImage]);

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

            const cacheKey = `${fastContentHash(finalSource)}|${activeStyle}|${focalId}`;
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
                    setSmartFrameNote(null);
                    userModifiedFramingRef.current = false;
                    caricatureCacheRef.current.clear();
                    const probe = new window.Image();
                    probe.onload = () => {
                        if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
                            setImageNaturalDims({ width: probe.naturalWidth, height: probe.naturalHeight });
                        }
                    };
                    probe.src = reader.result;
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
            userModifiedFramingRef.current = true;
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
            const hasActiveSummary = showSummary && effectiveSummary.trim().length > 0;
            const frameHeightRatio = getPhotoFrameHeightRatio(template, ratioId, hasActiveSummary);
            const photoBoxW = activeRatio.width;
            const photoBoxH = Math.max(120, activeRatio.height * frameHeightRatio);
            const dxCard = (e.clientX - drag.startX) / safeScale;
            const dyCard = (e.clientY - drag.startY) / safeScale;
            const rawPanX = drag.originPanX + (dxCard / photoBoxW) * 100;
            const rawPanY = drag.originPanY + (dyCard / photoBoxH) * 100;
            setPhotoPanX(clampPhotoPan(rawPanX, photoZoom));
            setPhotoPanY(clampPhotoPan(rawPanY, photoZoom));
        },
        [activeRatio.height, activeRatio.width, effectiveSummary, photoZoom, previewScale, ratioId, showSummary, template]
    );

    const handlePreviewPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragStateRef.current) return;
        dragStateRef.current = null;
        setIsDraggingPhoto(false);
        e.currentTarget.releasePointerCapture?.(e.pointerId);
    }, []);

    // Lock background page scroll while Photo Card Studio is open (preserving any outer modal lock)
    useEffect(() => {
        const bodyStyle = document.body.style;
        const htmlStyle = document.documentElement.style;
        const prevBodyOverflow = bodyStyle.overflow;
        const prevBodyOverscroll = bodyStyle.overscrollBehavior;
        const prevHtmlOverscroll = htmlStyle.overscrollBehavior;

        bodyStyle.overflow = 'hidden';
        bodyStyle.overscrollBehavior = 'none';
        htmlStyle.overscrollBehavior = 'none';

        return () => {
            bodyStyle.overflow = prevBodyOverflow;
            bodyStyle.overscrollBehavior = prevBodyOverscroll;
            htmlStyle.overscrollBehavior = prevHtmlOverscroll;
        };
    }, []);

    const photoZoomRef = useRef(photoZoom);
    photoZoomRef.current = photoZoom;

    // Attach a non-passive wheel listener on the preview frame so zoom prevents background scrolling cleanly
    useEffect(() => {
        const el = previewFrameRef.current;
        if (!el) return undefined;
        const onNativeWheel = (e: WheelEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (!hasUsableImage) return;
            const delta = e.deltaY < 0 ? 0.1 : -0.1;
            handleZoomChange(photoZoomRef.current + delta);
        };
        el.addEventListener('wheel', onNativeWheel, { passive: false });
        return () => el.removeEventListener('wheel', onNativeWheel);
    }, [handleZoomChange, hasUsableImage]);

    const captureCardBlob = useCallback(
        async (
            mimeType: 'image/jpeg' | 'image/png' | 'image/webp' = activeExportFormat.mimeType,
            qualityOverride?: number
        ): Promise<Blob> => {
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
                    photoPanX: clampPhotoPan(photoPanX, photoZoom),
                    photoPanY: clampPhotoPan(photoPanY, photoZoom),
                    photoMood,
                    source,
                    sourceColor: effectiveAccentColor,
                    category: effectiveCategory,
                    formattedDate,
                    highlightEnabled,
                    highlightStyle,
                    qrPlacement,
                    headlineScale,
                    showCategory,
                    showCta,
                    ctaText: effectiveCtaText,
                    articleUrl: link,
                    showQr,
                    showBrand,
                    brandName
                }),
                timeoutPromise
            ]);

            const quality =
                mimeType === 'image/png' ? 1.0 : Math.max(0.5, Math.min(1, qualityOverride ?? exportQuality));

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
        },
        [
            activeExportFormat.mimeType,
            activeRatio,
            brandName,
            caricatureImageUrl,
            caricatureStyle,
            customImageUrl,
            effectiveAccentColor,
            effectiveCategory,
            effectiveCtaText,
            effectiveSummary,
            effectiveTitle,
            exportImageUrl,
            exportQuality,
            focalId,
            formattedDate,
            hasUsableImage,
            headlineScale,
            highlightEnabled,
            highlightStyle,
            image,
            photoMood,
            photoPanX,
            photoPanY,
            photoZoom,
            qrPlacement,
            showBrand,
            showCategory,
            showCta,
            showQr,
            showSummary,
            source,
            template,
            link
        ]
    );

    const handleSmartAutoFrame = useCallback(async () => {
        const src = customImageUrl || exportImageUrl || image;
        if (!src || smartFramingLoading) return;
        userModifiedFramingRef.current = true;
        setSmartFramingLoading(true);
        setSmartFrameNote(null);
        try {
            const safeSrc = customImageUrl || exportImageUrl || (await imageDataUrlPromiseRef.current) || src;
            const res = await detectSmartFrame(safeSrc);
            if (res) {
                const neededZoom = getMinimumZoomForPan(res.panX, res.panY, 2.5);
                const nextZoom = Math.max(photoZoom, neededZoom);
                setFocalId(res.focalId);
                setPhotoZoom(nextZoom);
                setPhotoPanX(clampPhotoPan(res.panX, nextZoom));
                setPhotoPanY(clampPhotoPan(res.panY, nextZoom));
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

    const handleAiCopySuggest = useCallback(async () => {
        if (aiSummaryLoading) return;
        setAiSummaryLoading(true);
        try {
            const bestBody = await resolveArticleBodyForAi();
            const res = await suggestPhotoCardCopy(
                { id: articleKey, title, content: bestBody, summary: activeSummary },
                activeRatio.id,
                { forceRefresh: true }
            );
            if (res.headline) setCustomTitle(res.headline);
            if (res.subtitle) {
                setCustomSummary(res.subtitle);
                setShowSummary(true);
            }
            setSummaryProvider(res.provider);
            flashStatus('success', `AI শিরোনাম ও হাইলাইট তৈরি হয়েছে (${res.provider})`);
        } finally {
            setAiSummaryLoading(false);
        }
    }, [activeRatio.id, activeSummary, aiSummaryLoading, articleKey, flashStatus, resolveArticleBodyForAi, title]);

    const handleAiPresetApply = useCallback(async (mode: 'quote' | 'bullets') => {
        if (aiSummaryLoading) return;
        setAiSummaryLoading(true);
        try {
            const bestBody = await resolveArticleBodyForAi();
            const presets = await extractPhotoCardPresets({
                id: articleKey,
                title,
                content: bestBody,
                summary: activeSummary,
            });
            if (mode === 'quote' && presets.pullQuote) {
                setCustomSummary(`“${presets.pullQuote}”`);
                setShowSummary(true);
                flashStatus('success', `উক্তি প্রিসেট যুক্ত হয়েছে (${presets.provider})`);
            } else if (mode === 'bullets' && presets.bullets.length > 0) {
                setCustomSummary(presets.bullets.map((b) => `• ${b}`).join('\n'));
                setShowSummary(true);
                flashStatus('success', `৩টি মূল পয়েন্ট যুক্ত হয়েছে (${presets.provider})`);
            }
        } finally {
            setAiSummaryLoading(false);
        }
    }, [activeSummary, aiSummaryLoading, articleKey, flashStatus, resolveArticleBodyForAi, title]);

    const handleAiImageCaption = useCallback(async () => {
        const src = customImageUrl || exportImageUrl || image;
        if (!src || aiSummaryLoading) return;
        setAiSummaryLoading(true);
        try {
            const res = await describeOrOcrImageLocally(src, 'caption');
            if ('error' in res) {
                flashStatus('error', res.error);
            } else if (res.text) {
                setCustomSummary(res.text);
                setShowSummary(true);
                flashStatus('success', `ছবি বিশ্লেষণ সম্পন্ন (${res.provider})`);
            }
        } finally {
            setAiSummaryLoading(false);
        }
    }, [aiSummaryLoading, customImageUrl, exportImageUrl, flashStatus, image]);

    const saveBlobToDisk = useCallback(async (blob: Blob) => {
        const fmt = activeExportFormat;
        const filename = `bangla-news-${template}-${ratioId}-${Date.now()}.${fmt.extension}`;
        if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
            const { save } = await import('@tauri-apps/plugin-dialog');
            const { writeFile } = await import('@tauri-apps/plugin-fs');

            const filePath = await save({
                defaultPath: filename,
                filters: [{ name: `${fmt.label} Image`, extensions: [fmt.extension] }]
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
    }, [activeExportFormat, ratioId, template]);

    const handleDownload = async () => {
        if (exportingAction) return;
        setExportingAction('download');
        try {
            const blob = await captureCardBlob(activeExportFormat.mimeType, exportQuality);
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

    const handleCopyCaption = async () => {
        if (exportingAction) return;
        setExportingAction('caption');
        try {
            const caption = buildSocialCaption({
                title: effectiveTitle,
                summary: showSummary ? effectiveSummary : '',
                source,
                category: effectiveCategory,
                link,
                brandName
            });
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(caption);
                flashStatus('success', 'পোস্ট ক্যাপশন ক্লিপবোর্ডে কপি হয়েছে!');
            } else {
                flashStatus('error', 'এই পরিবেশে ক্লিপবোর্ড কপি সমর্থিত নয়।');
            }
        } catch {
            flashStatus('error', 'ক্যাপশন কপি করা যায়নি।');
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
        photoMood,
        source,
        sourceColor: effectiveAccentColor,
        category: effectiveCategory,
        formattedDate,
        highlightEnabled,
        highlightStyle,
        qrPlacement,
        headlineScale,
        showCategory,
        showCta,
        ctaText: effectiveCtaText,
        showBrand,
        brandName,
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
            onWheel={(e) => e.stopPropagation()}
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
                                {activeRatio.width * activeRatio.exportScale} × {activeRatio.height * activeRatio.exportScale} px • হাই-রেজোলিউশন {activeExportFormat.label}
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
                    <div
                        className="share-card-stage"
                        ref={previewStageRef}
                        style={{ '--stage-glow': hexToRgba(effectiveAccentColor, 0.18) } as React.CSSProperties}
                    >
                        <div className="sc-stage-glow" aria-hidden="true" />
                        <div
                            ref={previewFrameRef}
                            className={`share-card-scaled-frame ${hasUsableImage ? 'is-pannable' : ''} ${isDraggingPhoto ? 'is-dragging' : ''}`}
                            style={{
                                width: `${scaledWidth}px`,
                                height: `${scaledHeight}px`
                            }}
                            onPointerDown={handlePreviewPointerDown}
                            onPointerMove={handlePreviewPointerMove}
                            onPointerUp={handlePreviewPointerUp}
                            onPointerCancel={handlePreviewPointerUp}
                            onDoubleClick={hasUsableImage ? handleResetPhotoFraming : undefined}
                            title={hasUsableImage ? 'ড্র্যাগ করে সরান • হুইল দিয়ে জুম • ডাবল-ক্লিকে রিসেট' : undefined}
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
                            {isDraggingPhoto && (
                                <div className="sc-thirds-grid" aria-hidden="true">
                                    <span className="sc-tg-v sc-tg-v1" />
                                    <span className="sc-tg-v sc-tg-v2" />
                                    <span className="sc-tg-h sc-tg-h1" />
                                    <span className="sc-tg-h sc-tg-h2" />
                                </div>
                            )}
                            {showSafeZoneGuide && ratioId === 'story' && (
                                <div className="sc-safe-zone-guide" aria-hidden="true">
                                    <div className="sc-sz-top"><span>স্টোরি UI জোন</span></div>
                                    <div className="sc-sz-bottom"><span>রিপ্লাই / শেয়ার বার</span></div>
                                </div>
                            )}
                        </div>
                        <p className="sc-stage-hint">
                            <Move size={12} />
                            <span>
                                {hasUsableImage
                                    ? 'ড্র্যাগ করে সরান • স্ক্রল জুম • ডাবল-ক্লিক রিসেট • Ctrl+V নতুন ছবি'
                                    : 'Ctrl+V দিয়ে ক্লিপবোর্ড থেকে ছবি পেস্ট করুন'}
                            </span>
                        </p>
                    </div>

                    {/* Controls Column */}
                    <div className="share-card-controls">
                        <div className="sc-studio-tabs" role="tablist" aria-label="স্টুডিও ট্যাব">
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeStudioTab === 'design'}
                                className={`sc-studio-tab ${activeStudioTab === 'design' ? 'active' : ''}`}
                                onClick={() => setActiveStudioTab('design')}
                            >
                                ডিজাইন
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeStudioTab === 'photo'}
                                className={`sc-studio-tab ${activeStudioTab === 'photo' ? 'active' : ''}`}
                                onClick={() => setActiveStudioTab('photo')}
                            >
                                ছবি
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeStudioTab === 'export'}
                                className={`sc-studio-tab ${activeStudioTab === 'export' ? 'active' : ''}`}
                                onClick={() => setActiveStudioTab('export')}
                            >
                                টেক্সট ও রঙ
                            </button>
                        </div>

                        <div className="sc-controls-scroll">
                        {activeStudioTab === 'design' && (
                        <>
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
                                        <TemplateWireframe templateId={tpl.id} />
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
                            <div className="sc-control-label-row">
                                <span className="sc-control-label">সাইজ (ফরম্যাট)</span>
                                {ratioId === 'story' && (
                                    <button
                                        type="button"
                                        aria-pressed={showSafeZoneGuide}
                                        className={`sc-mini-btn ${showSafeZoneGuide ? 'sc-mini-btn--accent active' : ''}`}
                                        onClick={() => setShowSafeZoneGuide((p) => !p)}
                                    >
                                        <span>সেফ জোন</span>
                                    </button>
                                )}
                            </div>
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

                        {/* Display Options */}
                        <div className="sc-control-group sc-section-card">
                            <span className="sc-control-label">প্রদর্শন ও স্টাইল</span>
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
                                <button
                                    type="button"
                                    aria-pressed={showBrand}
                                    className={`sc-chip-toggle ${showBrand ? 'active' : ''}`}
                                    onClick={handleToggleBrand}
                                >
                                    <span>ব্র্যান্ড</span>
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
                            {highlightEnabled && (
                                <div className="sc-editor-field">
                                    <span className="sc-editor-field-label">হাইলাইট স্টাইল</span>
                                    <div className="sc-segmented" role="radiogroup" aria-label="হাইলাইট স্টাইল">
                                        {HIGHLIGHT_STYLES.map((hs) => (
                                            <button
                                                key={hs.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={highlightStyle === hs.id}
                                                className={`sc-seg-btn ${highlightStyle === hs.id ? 'active' : ''}`}
                                                onClick={() => handleHighlightStyleChange(hs.id)}
                                            >
                                                {hs.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <div className="sc-editor-field">
                                <div className="sc-control-label-row">
                                    <span className="sc-editor-field-label">শিরোনাম আকার</span>
                                    <span className="sc-zoom-value">{headlineScale > 0 ? `+${headlineScale}` : headlineScale}px</span>
                                </div>
                                <div className="sc-size-stepper">
                                    <button
                                        type="button"
                                        className="sc-seg-btn"
                                        onClick={() => handleHeadlineScaleChange(headlineScale - 1)}
                                        disabled={headlineScale <= -4}
                                        aria-label="শিরোনাম ছোট করুন"
                                    >
                                        A−
                                    </button>
                                    <button
                                        type="button"
                                        className="sc-seg-btn"
                                        onClick={() => handleHeadlineScaleChange(0)}
                                        disabled={headlineScale === 0}
                                    >
                                        ডিফল্ট
                                    </button>
                                    <button
                                        type="button"
                                        className="sc-seg-btn"
                                        onClick={() => handleHeadlineScaleChange(headlineScale + 1)}
                                        disabled={headlineScale >= 6}
                                        aria-label="শিরোনাম বড় করুন"
                                    >
                                        A+
                                    </button>
                                </div>
                            </div>
                            {articleQrMatrix && showQr && (template === 'editorial-light' || template === 'breaking-band') && (
                                <div className="sc-editor-field">
                                    <span className="sc-editor-field-label">কিউআর অবস্থান</span>
                                    <div className="sc-segmented sc-segmented--2" role="radiogroup" aria-label="কিউআর অবস্থান">
                                        {QR_PLACEMENTS.map((pl) => (
                                            <button
                                                key={pl.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={qrPlacement === pl.id}
                                                className={`sc-seg-btn ${qrPlacement === pl.id ? 'active' : ''}`}
                                                onClick={() => handleQrPlacementChange(pl.id)}
                                            >
                                                {pl.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {qrWarning && (
                                <div className="sc-guard-warning" role="status">
                                    <AlertCircle size={13} />
                                    <span>{qrWarning.message}</span>
                                </div>
                            )}
                        </div>
                        </>
                        )}

                        {activeStudioTab === 'photo' && (
                        <>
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
                                    <div className="sc-focal-grid" role="radiogroup" aria-label="ছবির ফোকাস">
                                        {FOCAL_POSITIONS.map((pos) => (
                                            <button
                                                key={pos.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={focalId === pos.id}
                                                aria-label={pos.label}
                                                title={pos.label}
                                                className={`sc-focal-cell ${focalId === pos.id ? 'active' : ''}`}
                                                onClick={() => handleFocalChange(pos.id)}
                                            >
                                                <span className="sc-focal-dot" aria-hidden="true" />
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
                                            onChange={(e) => handleZoomChange(Number(e.target.value))}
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
                                    {isLowResImage && imageNaturalDims && (
                                        <div className="sc-guard-warning" role="status">
                                            <AlertCircle size={13} />
                                            <span>
                                                মূল ছবির রেজোলিউশন কম ({imageNaturalDims.width}×{imageNaturalDims.height}px) — এক্সপোর্টে কিছুটা ঝাপসা হতে পারে।
                                            </span>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {hasUsableImage && (
                            <div className="sc-control-group sc-section-card">
                                <span className="sc-control-label">ছবির মুড (ফিল্টার)</span>
                                <div className="sc-segmented sc-segmented--4" role="radiogroup" aria-label="ছবির মুড">
                                    {PHOTO_MOODS.map((mood) => (
                                        <button
                                            key={mood.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={photoMood === mood.id}
                                            className={`sc-seg-btn ${photoMood === mood.id ? 'active' : ''}`}
                                            onClick={() => handlePhotoMoodChange(mood.id)}
                                        >
                                            {mood.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {hasUsableImage && (
                            <div className="sc-control-group sc-section-card">
                                <span className="sc-control-label">স্যাটায়ার ও কার্টুন</span>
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
                                {caricatureStyle !== 'none' && (
                                    <div className="sc-caricature-panel">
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
                            </div>
                        )}
                        </>
                        )}

                        {activeStudioTab === 'export' && (
                        <>
                        {/* AI Summary + Inline Text Editor */}
                        <div className="sc-control-group sc-section-card">
                            <div className="sc-control-label-row">
                                <span className="sc-control-label">টেক্সট সম্পাদনা</span>
                                <div className="sc-photo-action-btns">
                                    <button
                                        type="button"
                                        className="sc-mini-btn sc-tool-btn--ai"
                                        onClick={handleAiSummaryRefresh}
                                        disabled={aiSummaryLoading}
                                        title="সম্পূর্ণ প্রতিবেদন থেকে লোকাল AI দিয়ে মূল পয়েন্ট তৈরি করুন (শিরোনাম অপরিবর্তিত থাকবে)"
                                    >
                                        {aiSummaryLoading ? <Loader2 size={12} className="sc-spin" /> : <Sparkles size={12} />}
                                        <span>AI মূল পয়েন্ট</span>
                                    </button>
                                    <button
                                        type="button"
                                        className="sc-mini-btn sc-tool-btn--ai"
                                        onClick={handleAiCopySuggest}
                                        disabled={aiSummaryLoading}
                                        title="AI শিরোনাম হাইলাইট ও সারসংক্ষেপ সাজান"
                                    >
                                        <Sparkles size={12} />
                                        <span>AI কপি</span>
                                    </button>
                                    <button
                                        type="button"
                                        className="sc-mini-btn"
                                        onClick={() => void handleAiPresetApply('quote')}
                                        disabled={aiSummaryLoading}
                                        title="সেরা উক্তি (Pull-quote) বসান"
                                    >
                                        <span>উক্তি</span>
                                    </button>
                                    <button
                                        type="button"
                                        className="sc-mini-btn"
                                        onClick={() => void handleAiPresetApply('bullets')}
                                        disabled={aiSummaryLoading}
                                        title="৩টি সংক্ষিপ্ত মূল তথ্য বসান"
                                    >
                                        <span>৩ পয়েন্ট</span>
                                    </button>
                                    <button
                                        type="button"
                                        className="sc-mini-btn"
                                        onClick={handleAiImageCaption}
                                        disabled={aiSummaryLoading}
                                        title="ভিশন মডেল দিয়ে ছবির ক্যাপশন/বর্ণনা তৈরি করুন"
                                    >
                                        <span>ছবি AI</span>
                                    </button>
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

                        {/* Branding, Accent Color & Export Format */}
                        <div className="sc-control-group sc-section-card">
                            <span className="sc-control-label">রঙ, ব্র্যান্ডিং ও ফরম্যাট</span>
                            <div className="sc-editor-field">
                                <span className="sc-editor-field-label">অ্যাকসেন্ট রঙ</span>
                                <div className="sc-swatch-row" role="radiogroup" aria-label="অ্যাকসেন্ট রঙ">
                                    {PHOTO_CARD_ACCENT_PRESETS.map((preset) => {
                                        const isSelected = accentColorOverride === preset.color;
                                        return (
                                            <button
                                                key={preset.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={isSelected}
                                                aria-label={preset.label}
                                                title={preset.label}
                                                className={`sc-color-swatch ${isSelected ? 'active' : ''} ${preset.id === 'auto' ? 'sc-color-swatch--auto' : ''}`}
                                                style={preset.color ? { backgroundColor: preset.color } : undefined}
                                                onClick={() => handleAccentColorChange(preset.color)}
                                            />
                                        );
                                    })}
                                    <input
                                        type="color"
                                        className="sc-color-input"
                                        value={/^#[0-9a-f]{6}$/i.test(effectiveAccentColor) ? effectiveAccentColor : '#dc2626'}
                                        onChange={(e) => handleAccentColorChange(e.target.value)}
                                        aria-label="কাস্টম অ্যাকসেন্ট রঙ"
                                        title="কাস্টম রঙ নির্বাচন করুন"
                                    />
                                </div>
                            </div>
                            <label className="sc-editor-field">
                                <span className="sc-editor-field-label">ব্র্যান্ডের নাম</span>
                                <input
                                    type="text"
                                    className="sc-editor-input"
                                    value={brandName}
                                    onChange={(e) => handleBrandNameChange(e.target.value)}
                                    placeholder={DEFAULT_BRAND_NAME}
                                />
                            </label>
                            <label className="sc-editor-field">
                                <span className="sc-editor-field-label">ফুটার বার্তা (CTA)</span>
                                <input
                                    type="text"
                                    className="sc-editor-input"
                                    value={ctaText}
                                    onChange={(e) => handleCtaTextChange(e.target.value)}
                                    placeholder={DEFAULT_CTA_TEXT}
                                />
                            </label>
                            <div className="sc-editor-field">
                                <span className="sc-editor-field-label">এক্সপোর্ট ফরম্যাট</span>
                                <div className="sc-segmented" role="radiogroup" aria-label="এক্সপোর্ট ফরম্যাট">
                                    {EXPORT_FORMATS.map((fmt) => (
                                        <button
                                            key={fmt.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={exportFormat === fmt.id}
                                            className={`sc-seg-btn ${exportFormat === fmt.id ? 'active' : ''}`}
                                            onClick={() => handleExportFormatChange(fmt.id)}
                                        >
                                            {fmt.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {activeExportFormat.supportsQuality && (
                                <div className="sc-zoom-row">
                                    <span className="sc-editor-field-label">কোয়ালিটি</span>
                                    <input
                                        type="range"
                                        min={0.6}
                                        max={1}
                                        step={0.02}
                                        value={exportQuality}
                                        onChange={(e) => handleExportQualityChange(Number(e.target.value))}
                                        className="sc-zoom-slider"
                                        style={{
                                            '--zoom-pct': `${Math.round(((exportQuality - 0.6) / 0.4) * 100)}%`
                                        } as React.CSSProperties}
                                        aria-label="এক্সপোর্ট কোয়ালিটি"
                                    />
                                    <span className="sc-zoom-value">{Math.round(exportQuality * 100)}%</span>
                                </div>
                            )}
                        </div>
                        </>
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
                        <div className="share-card-actions share-card-actions--3">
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
                                <span>ডাউনলোড ({activeExportFormat.label})</span>
                            </button>

                            <button
                                type="button"
                                className="btn-copy"
                                onClick={handleCopyImage}
                                disabled={Boolean(exportingAction)}
                            >
                                {exportingAction === 'copy' ? (
                                    <Loader2 size={16} className="sc-spin" />
                                ) : (
                                    <Copy size={16} />
                                )}
                                <span>কপি করুন</span>
                            </button>

                            <button
                                type="button"
                                className="btn-copy"
                                onClick={handleCopyCaption}
                                disabled={Boolean(exportingAction)}
                                title="শিরোনাম, সারাংশ, লিংক ও হ্যাশট্যাগসহ পোস্ট ক্যাপশন কপি করুন"
                            >
                                {exportingAction === 'caption' ? (
                                    <Loader2 size={16} className="sc-spin" />
                                ) : (
                                    <FileText size={16} />
                                )}
                                <span>ক্যাপশন</span>
                            </button>

                            <button
                                type="button"
                                className="btn-share"
                                onClick={handleShare}
                                disabled={Boolean(exportingAction)}
                            >
                                {exportingAction === 'share' ? (
                                    <Loader2 size={16} className="sc-spin" />
                                ) : (
                                    <Share2 size={16} />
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
