export interface PhotoCardTemplate {
    id: string;
    label: string;
    description: string;
}

export interface AspectRatioOption {
    id: string;
    label: string;
    width: number;
    height: number;
    exportScale: number;
}

export interface FocalPositionOption {
    id: string;
    label: string;
    cssValue: string;
    xRatio: number;
    yRatio: number;
}

export interface AccentPreset {
    id: string;
    label: string;
    color: string;
}

export type ExportFormatId = 'jpg' | 'png' | 'webp';
export type HighlightStyleId = 'color' | 'pill' | 'underline';
export type PhotoMoodId = 'natural' | 'warm' | 'dramatic' | 'bw';
export type QrPlacementId = 'auto' | 'footer';

export interface HighlightStyleOption {
    id: HighlightStyleId;
    label: string;
}

export interface PhotoMoodOption {
    id: PhotoMoodId;
    label: string;
    cssFilter: string;
}

export interface QrPlacementOption {
    id: QrPlacementId;
    label: string;
}

export interface ExportFormatOption {
    id: ExportFormatId;
    label: string;
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
    extension: string;
    supportsQuality: boolean;
}

export interface HeadlineSegment {
    text: string;
    highlight: boolean;
}

export const PHOTO_CARD_SANS_FONT =
    "'Noto Sans Bengali', 'Inter', system-ui, -apple-system, sans-serif";

export const PHOTO_CARD_SERIF_FONT =
    "'Noto Serif Bengali', 'Noto Sans Bengali', serif";

export const DEFAULT_BRAND_NAME = 'বাংলার খবর';

export const PHOTO_CARD_TEMPLATES: PhotoCardTemplate[] = [
    { id: 'tv-dark', label: 'টিভি কার্ড', description: 'ফুল-ব্লিড ডার্ক' },
    { id: 'editorial-light', label: 'সম্পাদকীয়', description: 'ক্লাসিক প্রিন্ট' },
    { id: 'breaking-band', label: 'ব্রেকিং', description: 'হাইলাইট ব্যান্ড' },
    { id: 'quote-card', label: 'উক্তি কার্ড', description: 'মিনিমাল উক্তি' },
    { id: 'split-magazine', label: 'স্প্লিট', description: 'ম্যাগাজিন লেআউট' },
    { id: 'glass-overlay', label: 'গ্লাস কার্ড', description: 'ফ্রস্টেড গ্লাস' },
    { id: 'key-points', label: 'পয়েন্ট কার্ড', description: 'মূল ৩ পয়েন্ট' }
];

export const HIGHLIGHT_STYLES: HighlightStyleOption[] = [
    { id: 'color', label: 'রঙ' },
    { id: 'pill', label: 'মার্কার' },
    { id: 'underline', label: 'আন্ডারলাইন' }
];

export const PHOTO_MOODS: PhotoMoodOption[] = [
    { id: 'natural', label: 'ন্যাচারাল', cssFilter: 'none' },
    { id: 'warm', label: 'ওয়ার্ম', cssFilter: 'contrast(1.06) saturate(1.1) sepia(0.14) brightness(1.02)' },
    { id: 'dramatic', label: 'ড্রামাটিক', cssFilter: 'contrast(1.2) saturate(0.84) brightness(0.92)' },
    { id: 'bw', label: 'সাদাকালো', cssFilter: 'grayscale(1) contrast(1.18) brightness(0.98)' }
];

export const QR_PLACEMENTS: QrPlacementOption[] = [
    { id: 'auto', label: 'স্বয়ংক্রিয়' },
    { id: 'footer', label: 'ফুটার' }
];

export const ASPECT_RATIOS: AspectRatioOption[] = [
    { id: 'square', label: '১:১ ফিড', width: 540, height: 540, exportScale: 4 },
    { id: 'portrait', label: '৪:৫ পোর্ট্রেট', width: 540, height: 675, exportScale: 3 },
    { id: 'story', label: '৯:১৬ স্টোরি', width: 540, height: 960, exportScale: 3 },
    { id: 'landscape', label: '১৬:৯ পোস্ট', width: 960, height: 540, exportScale: 2 }
];

export const FOCAL_POSITIONS: FocalPositionOption[] = [
    { id: 'top-left', label: 'উপরে-বামে', cssValue: '18% 18%', xRatio: 0.18, yRatio: 0.18 },
    { id: 'top', label: 'উপরে', cssValue: '50% 18%', xRatio: 0.5, yRatio: 0.18 },
    { id: 'top-right', label: 'উপরে-ডানে', cssValue: '82% 18%', xRatio: 0.82, yRatio: 0.18 },
    { id: 'left', label: 'বামে', cssValue: '18% 50%', xRatio: 0.18, yRatio: 0.5 },
    { id: 'center', label: 'মাঝে', cssValue: '50% 50%', xRatio: 0.5, yRatio: 0.5 },
    { id: 'right', label: 'ডানে', cssValue: '82% 50%', xRatio: 0.82, yRatio: 0.5 },
    { id: 'bottom-left', label: 'নিচে-বামে', cssValue: '18% 82%', xRatio: 0.18, yRatio: 0.82 },
    { id: 'bottom', label: 'নিচে', cssValue: '50% 82%', xRatio: 0.5, yRatio: 0.82 },
    { id: 'bottom-right', label: 'নিচে-ডানে', cssValue: '82% 82%', xRatio: 0.82, yRatio: 0.82 }
];

export const PHOTO_CARD_ACCENT_PRESETS: AccentPreset[] = [
    { id: 'auto', label: 'অটো (উৎস)', color: '' },
    { id: 'red', label: 'লাল', color: '#dc2626' },
    { id: 'crimson', label: 'মেরুন', color: '#9f1239' },
    { id: 'green', label: 'সবুজ', color: '#006a4e' },
    { id: 'blue', label: 'নীল', color: '#1d4ed8' },
    { id: 'amber', label: 'অ্যাম্বার', color: '#b45309' },
    { id: 'slate', label: 'স্লেট', color: '#334155' }
];

export const EXPORT_FORMATS: ExportFormatOption[] = [
    { id: 'jpg', label: 'JPG', mimeType: 'image/jpeg', extension: 'jpg', supportsQuality: true },
    { id: 'png', label: 'PNG', mimeType: 'image/png', extension: 'png', supportsQuality: false },
    { id: 'webp', label: 'WebP', mimeType: 'image/webp', extension: 'webp', supportsQuality: true }
];

export function resolveFocalPosition(focalId: string): FocalPositionOption {
    return FOCAL_POSITIONS.find((f) => f.id === focalId) || FOCAL_POSITIONS[1];
}

/**
 * Returns the maximum safe CSS/Canvas pan percentage along either axis
 * before the scaled photo reveals an empty edge strip.
 */
export function getMaxSafePan(zoom: number): number {
    const safeZoom = Number.isFinite(zoom) ? Math.max(1, Math.min(3, zoom)) : 1;
    return Math.round(Math.max(0, 50 * (safeZoom - 1)) * 10) / 10;
}

/**
 * Clamps a pan percentage so the image always completely covers its frame at the given zoom.
 */
export function clampPhotoPan(pan: number, zoom: number): number {
    if (!Number.isFinite(pan)) return 0;
    const limit = getMaxSafePan(zoom);
    if (limit <= 0) return 0;
    return Math.round(Math.max(-limit, Math.min(limit, pan)) * 10) / 10;
}

/**
 * Computes the minimum zoom level required so the given (panX, panY) offset
 * keeps the photo flush against all frame edges.
 */
export function getMinimumZoomForPan(panX: number, panY: number, maxZoom = 2.5): number {
    const maxAbs = Math.max(Math.abs(panX), Math.abs(panY));
    if (maxAbs <= 0.1) return 1;
    const required = 1 + maxAbs / 50;
    const rounded = Math.ceil(required * 20) / 20; // snap to 0.05 slider step
    return Math.max(1, Math.min(maxZoom, rounded));
}

export function getPhotoMoodFilter(moodId: string | undefined): string {
    return PHOTO_MOODS.find((m) => m.id === moodId)?.cssFilter || 'none';
}

/**
 * Returns WCAG-friendly foreground ink ('#ffffff' or '#0f172a') for a given background hex color.
 */
export function getContrastInk(hexColor: string | undefined): '#ffffff' | '#0f172a' {
    const clean = String(hexColor || '').trim().replace('#', '');
    if (!/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(clean)) return '#ffffff';
    const full =
        clean.length === 3
            ? clean
                  .split('')
                  .map((c) => c + c)
                  .join('')
            : clean;
    const r = parseInt(full.slice(0, 2), 16) / 255;
    const g = parseInt(full.slice(2, 4), 16) / 255;
    const b = parseInt(full.slice(4, 6), 16) / 255;
    const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    return lum > 0.44 ? '#0f172a' : '#ffffff';
}

/**
 * Converts a hex color to rgba() for soft glows, tints, and translucent overlays.
 */
export function hexToRgba(hexColor: string | undefined, alpha: number): string {
    const clean = String(hexColor || '').trim().replace('#', '');
    if (!/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(clean)) {
        return `rgba(220, 38, 38, ${alpha})`;
    }
    const full =
        clean.length === 3
            ? clean
                  .split('')
                  .map((c) => c + c)
                  .join('')
            : clean;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/**
 * Returns Story-mode UI safe-zone insets (top/bottom px on base 540×960 canvas)
 * so text and branding avoid Instagram/Facebook/WhatsApp Story chrome.
 */
export function getStorySafeZoneInsets(ratioId: string): { top: number; bottom: number } {
    if (ratioId === 'story') {
        return { top: 68, bottom: 88 };
    }
    return { top: 0, bottom: 0 };
}

/**
 * Extracts up to `maxPoints` concise numbered Bangla/English takeaways from a summary string
 * for the Key Points photo card template.
 */
export function extractKeyPoints(summary: string | undefined, maxPoints = 3): string[] {
    const raw = String(summary || '').replace(/\r/g, '\n').trim();
    if (!raw) return [];
    const parts = raw
        .split(/(?:[\n•▪▸]+|(?<=[।?!])\s+)/)
        .map((s) => s.replace(/^[\d০-৯]+[.)।:\-\s]+/, '').trim())
        .filter((s) => s.length >= 12);
    if (parts.length === 0 && raw.length >= 8) return [raw];
    return parts.slice(0, maxPoints);
}

/**
 * Shared photo container height fraction for non-full-bleed templates
 * so vertical drag-to-pan matches the cursor 1:1 and matches Canvas export.
 */
export function getPhotoFrameHeightRatio(
    templateId: string,
    ratioId: string,
    hasSummary: boolean
): number {
    if (templateId === 'editorial-light') {
        if (hasSummary) {
            if (ratioId === 'landscape') return 0.41;
            if (ratioId === 'square') return 0.40;
            if (ratioId === 'portrait') return 0.44;
            return 0.42;
        }
        return ratioId === 'landscape' ? 0.44 : 0.45;
    }
    if (templateId === 'breaking-band') {
        if (hasSummary) {
            if (ratioId === 'landscape') return 0.41;
            if (ratioId === 'square') return 0.41;
            if (ratioId === 'portrait') return 0.44;
            return 0.42;
        }
        return ratioId === 'landscape' ? 0.44 : 0.46;
    }
    if (templateId === 'split-magazine') {
        return ratioId === 'landscape' ? 1 : 0.48;
    }
    if (templateId === 'key-points') {
        return ratioId === 'landscape' ? 0.32 : 0.30;
    }
    return 1;
}

/**
 * Builds a clean social-media post caption from card content.
 */
export function buildSocialCaption(params: {
    title: string;
    summary?: string;
    source?: string;
    category?: string;
    link?: string;
    brandName?: string;
}): string {
    const title = params.title.replace(/\*\*([^*]+)\*\*/g, '$1').trim();
    const summary = String(params.summary || '').trim();
    const source = String(params.source || '').trim();
    const category = String(params.category || '').trim();
    const link = String(params.link || '').trim();

    const blocks: string[] = [];
    if (title) blocks.push(title);
    if (summary && summary !== title) blocks.push(summary);
    if (source) blocks.push(`সূত্র: ${source}`);
    if (link && /^https?:\/\//i.test(link)) blocks.push(`বিস্তারিত: ${link}`);

    const tags = ['#বাংলাসংবাদ', '#বাংলারখবর'];
    if (category && category.length <= 24) {
        const cleanTag = category.replace(/[\s/•,;:]+/g, '');
        if (cleanTag) tags.push(`#${cleanTag}`);
    }
    blocks.push(tags.join(' '));
    return blocks.join('\n\n');
}

/**
 * Fast 32-bit FNV-1a hash for collision-resistant cache keys (e.g. caricature data URLs).
 */
export function fastContentHash(input: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(16)}_${input.length}`;
}

/**
 * Splits a Bangla news headline into regular and highlighted segments,
 * inspired by Bangladeshi news portals (colon lead-ins, quoted phrases, or opening hook).
 */
export function parseHeadlineSegments(rawTitle: unknown, enabled: boolean = true): HeadlineSegment[] {
    const title = String(rawTitle || '').trim();
    if (!title) return [];
    const plainWithoutMarkers = title.replace(/\*\*([^*]+)\*\*/g, '$1');
    if (!enabled) return [{ text: plainWithoutMarkers, highlight: false }];

    // 0. Explicit AI/user highlight markers: **important words**
    const explicitRegex = /(\*\*[^*]+\*\*)/g;
    if (explicitRegex.test(title)) {
        const parts = title.split(explicitRegex).filter(Boolean);
        return parts.map((part) => {
            if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
                return { text: part.slice(2, -2), highlight: true };
            }
            return { text: part, highlight: false };
        });
    }

    // 1. Highlight lead-in before a colon (e.g., "ব্রেকিং: ..." or "ঢাকায় বৃষ্টি: ...")
    const colonMatch = title.match(/^(.{2,40}?(?::|ঃ))(\s+.*)$/s);
    if (colonMatch) {
        return [
            { text: colonMatch[1], highlight: true },
            { text: colonMatch[2], highlight: false }
        ];
    }

    // 2. Highlight quoted phrases (‘...’, “...”, "...", '...')
    const quoteRegex = /(‘[^’]{2,}’|“[^”]{2,}”|"[^"]{2,}"|'[^']{2,}')/g;
    if (quoteRegex.test(title)) {
        const parts = title.split(quoteRegex).filter(Boolean);
        return parts.map((part) => ({
            text: part,
            highlight: /^(‘.*’|“.*”|".*"|'.*')$/.test(part)
        }));
    }

    // 3. Fallback: highlight the opening hook (first 2 words, up to ~26 chars) if headline has enough words
    const words = title.split(/\s+/);
    if (words.length >= 5) {
        const hookWords = words.slice(0, 2).join(' ');
        if (hookWords.length <= 26) {
            const rest = title.slice(hookWords.length);
            return [
                { text: hookWords, highlight: true },
                { text: rest, highlight: false }
            ];
        }
    }

    return [{ text: title, highlight: false }];
}

/**
 * Computes balanced headline font size (in px for a 540px-wide canvas)
 * based on character count, template, aspect ratio, and whether a summary block is shown.
 */
export function getHeadlineFontSize(
    title: unknown,
    templateId: string,
    ratioId: string,
    hasSummary: boolean = false,
    scaleOffset: number = 0
): number {
    const length = String(title || '').trim().length;
    let baseSize: number;

    if (length <= 36) baseSize = 33;
    else if (length <= 60) baseSize = 29;
    else if (length <= 88) baseSize = 25;
    else if (length <= 120) baseSize = 22;
    else baseSize = 19;

    if (templateId === 'quote-card') {
        baseSize += 3;
    } else if (templateId === 'editorial-light') {
        baseSize -= 1;
    } else if (templateId === 'key-points') {
        baseSize -= 4;
    } else if (templateId === 'glass-overlay') {
        baseSize -= 2;
    } else if (templateId === 'split-magazine' && ratioId === 'landscape') {
        baseSize -= 4;
    }

    if (ratioId === 'landscape') {
        baseSize += 6;
    } else if (ratioId === 'portrait') {
        baseSize += 2;
    } else if (ratioId === 'story') {
        baseSize += 4;
    }

    if (hasSummary) {
        if (ratioId === 'square') baseSize -= 3;
        else if (ratioId === 'portrait' || ratioId === 'landscape') baseSize -= 2;
        else baseSize -= 1;
    }

    return Math.max(16, Math.min(48, baseSize + scaleOffset));
}

/**
 * Computes balanced summary deck font size for photo cards across templates and ratios.
 */
export function getSummaryFontSize(templateId: string, ratioId: string): number {
    let size = 13.5;
    if (ratioId === 'portrait' || ratioId === 'landscape') {
        size = 14.5;
    } else if (ratioId === 'story') {
        size = 15.5;
    }
    if (templateId === 'quote-card') {
        size += 0.5;
    }
    return size;
}

export function escapeCssUrl(url: unknown): string {
    return String(url || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function detectImageMimeType(bytes: Uint8Array | null | undefined, headerType: string = ''): string {
    if (bytes && bytes.length >= 12) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
            return 'image/png';
        }
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
            return 'image/jpeg';
        }
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
            return 'image/gif';
        }
        if (
            bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
        ) {
            return 'image/webp';
        }
    }
    const cleanHeader = String(headerType || '').split(';')[0].trim().toLowerCase();
    if (cleanHeader.startsWith('image/')) {
        return cleanHeader;
    }
    return 'image/jpeg';
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string = 'image/jpeg'): string {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
    }
    return `data:${mimeType};base64,${btoa(binary)}`;
}

type FetchLike = (
    url: string,
    init?: RequestInit
) => Promise<{
    ok: boolean;
    arrayBuffer: () => Promise<ArrayBuffer>;
    headers?: { get?: (name: string) => string | null };
}>;

async function fetchImageBytesAsDataUrl(
    fetchFn: FetchLike,
    url: string,
    fetchOptions: RequestInit = {},
    timeoutMs: number = 7000
): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchFn(url, {
            ...fetchOptions,
            signal: controller.signal
        });
        if (!response || !response.ok) return null;
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        if (bytes.length < 64) return null;
        const contentType = response.headers?.get?.('content-type') || '';
        // Reject HTML error pages returned by proxies/CDNs
        if (contentType.toLowerCase().includes('text/html')) return null;
        const mimeType = detectImageMimeType(bytes, contentType);
        return bytesToDataUrl(bytes, mimeType);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Resolves a remote news image URL into a CORS-safe local `data:` URL so
 * `html2canvas` never drops or blanks the photo when exporting PNGs.
 * Uses Tauri's native HTTP client when running in the desktop app, and
 * falls back to CORS fetch + CORS image proxies in web browsers.
 */
export async function resolveImageToDataUrl(imageUrl: unknown): Promise<string | null> {
    if (!imageUrl || typeof imageUrl !== 'string') return null;
    const trimmed = imageUrl.trim();
    if (!trimmed) return null;

    // Already local/inline (data:, blob:, or same-origin relative path)
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('/')) {
        return trimmed;
    }

    if (!/^https?:\/\//i.test(trimmed)) {
        return trimmed;
    }

    // 1. Tauri native HTTP bypasses browser CORS completely
    if (typeof window !== 'undefined' && (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
        try {
            const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
            const dataUrl = await fetchImageBytesAsDataUrl(
                tauriFetch as FetchLike,
                trimmed,
                {
                    method: 'GET',
                    headers: {
                        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
                    }
                },
                8000
            );
            if (dataUrl) return dataUrl;
        } catch {
            // Fall through to browser/proxy strategies
        }
    }

    const fetchFn: FetchLike | undefined = (typeof window !== 'undefined' && typeof window.fetch === 'function')
        ? window.fetch.bind(window)
        : globalThis.fetch;

    if (typeof fetchFn !== 'function') return null;

    // 2. Direct CORS fetch (works for CDNs that send Access-Control-Allow-Origin)
    const directDataUrl = await fetchImageBytesAsDataUrl(
        fetchFn,
        trimmed,
        { mode: 'cors' },
        4500
    );
    if (directDataUrl) return directDataUrl;

    // 3. CORS-enabled image proxies for web browser fallback
    const proxyUrls = [
        `https://wsrv.nl/?url=${encodeURIComponent(trimmed)}&output=png`,
        `https://corsproxy.io/?${encodeURIComponent(trimmed)}`
    ];

    for (const proxyUrl of proxyUrls) {
        const proxied = await fetchImageBytesAsDataUrl(fetchFn, proxyUrl, { mode: 'cors' }, 6000);
        if (proxied) return proxied;
    }

    return null;
}
