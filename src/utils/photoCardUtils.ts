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
}

export interface HeadlineSegment {
    text: string;
    highlight: boolean;
}

export const PHOTO_CARD_TEMPLATES: PhotoCardTemplate[] = [
    { id: 'tv-dark', label: 'টিভি কার্ড', description: 'ফুল-ব্লিড ডার্ক' },
    { id: 'editorial-light', label: 'সম্পাদকীয়', description: 'ক্লাসিক লাইট' },
    { id: 'breaking-band', label: 'ব্রেকিং', description: 'হাইলাইট ব্যান্ড' },
    { id: 'quote-card', label: 'উক্তি কার্ড', description: 'মিনিমাল উক্তি' }
];

export const ASPECT_RATIOS: AspectRatioOption[] = [
    { id: 'square', label: '১:১ ফিড', width: 540, height: 540, exportScale: 4 },
    { id: 'portrait', label: '৪:৫ পোর্ট্রেট', width: 540, height: 675, exportScale: 3 },
    { id: 'story', label: '৯:১৬ স্টোরি', width: 540, height: 960, exportScale: 3 },
    { id: 'landscape', label: '১৬:৯ পোস্ট', width: 960, height: 540, exportScale: 2 }
];

export const FOCAL_POSITIONS: FocalPositionOption[] = [
    { id: 'top', label: 'উপরে', cssValue: 'center 18%' },
    { id: 'center', label: 'মাঝে', cssValue: 'center 50%' },
    { id: 'bottom', label: 'নিচে', cssValue: 'center 82%' }
];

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
    hasSummary: boolean = false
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

    return Math.max(17, Math.min(44, baseSize));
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
