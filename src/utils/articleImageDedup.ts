import { normalizeBanglaText } from './articleCleaner';

export interface DeduplicateArticleImagesOptions {
    sourceId?: string | null;
    articleUrl?: string | null;
    preferCleanBodyLead?: boolean;
}

export interface DeduplicateArticleImagesResult {
    html: string;
    leadImage: string | null;
    removedCount: number;
    promotedBodyImage: boolean;
}

interface CanonicalImageInfo {
    signature: string;
    rootDomain: string;
    pathname: string;
    stem: string;
}

const GENERIC_STEMS = new Set([
    'image',
    'images',
    'photo',
    'photos',
    'picture',
    'banner',
    'cover',
    'default',
    'featured',
    'thumb',
    'thumbnail',
    'unnamed',
    'upload',
    'media',
    'placeholder',
    'article',
    'news',
    'story',
    'header',
    'share',
    'social',
]);

// Subdirectories commonly used for social/OG-framed or bannered variants of a lead photo
const SOCIAL_FRAME_PATH_REGEX = /(?:^|\/)(?:sm|og|og[-_]?images?|social|share|fb|twitter|watermark(?:ed)?|framed?|banner(?:ed)?)(?:\/|$)/i;
const SOCIAL_FRAME_PREFIX_REGEX = /^(?:og|fb|social|share|twitter|watermark|wm|sm)[-_]/i;
const SOCIAL_FRAME_SUFFIX_REGEX = /[-_.](?:og|fb|social|share|twitter|watermark|wm|framed?|sm|ogimg|card)$/i;

// Thumbnail / low-res markers we should never promote over a hero image
const THUMBNAIL_URL_REGEX = /(?:^|\/)(?:thumbs?|thumbnails?|icons?|avatars?|mini|tiny)(?:\/|$)|[-_.](?:thumb|thumbnail|tiny|xs|mini)$/i;

// Known portals whose og:image embeds a promotional frame/banner while the body image is clean
const SOCIAL_FRAMED_OG_HOSTS_REGEX = /(?:^|\.)risingbd\.com$/i;
const SOCIAL_FRAMED_OG_SOURCE_IDS = new Set(['risingbd']);

// Variant suffixes/prefixes stripped when comparing image basenames
const VARIANT_PREFIX_REGEX = /^(?:og|fb|social|share|twitter|watermark|wm|sm|lg|md|xl|thumb|thumbnail|cropped|resized|scaled|w_\d+|h_\d+|q_\d+)[-_]+/i;
const VARIANT_SUFFIX_REGEX = /(?:[-_.]\d{2,4}x\d{2,4}(?:x\d+)?|[-_.](?:og|fb|social|share|twitter|watermark|wm|framed?|sm|lg|md|xl|thumb|thumbnail|cropped|resized|scaled|banner|card|ogimg|webp|avif|min|copy))+$/i;

// Photo credit / caption detector for siblings immediately following a removed image
const PHOTO_CAPTION_REGEX = /^(?:ছবি|ফাইল\s*ছবি|প্রতীকী\s*ছবি|সংগৃহীত\s*ছবি|ফাইল\s*ফটো|photo|image|credit|file\s*photo)\s*:?/i;

const unwrapProxiedImageUrl = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        // Unwrap Next.js image optimizer: /_next/image?url=...
        if (parsed.pathname.includes('/_next/image')) {
            const inner = parsed.searchParams.get('url');
            if (inner && /^https?:\/\//i.test(inner)) {
                return inner;
            }
        }
        // Unwrap Cloudflare image resize: /cdn-cgi/image/.../https://...
        const cfMatch = parsed.pathname.match(/\/cdn-cgi\/image\/[^/]+\/(https?:\/\/.+)$/i);
        if (cfMatch?.[1]) {
            return cfMatch[1];
        }
    } catch {
        // Keep trimmed raw URL for relative or malformed strings
    }
    return trimmed;
};

const getRootDomain = (hostname: string): string => {
    const clean = hostname.toLowerCase().replace(/^www\./, '');
    const parts = clean.split('.').filter(Boolean);
    if (parts.length <= 2) return clean;
    // Handle common multi-part ccTLDs such as .com.bd, .co.uk, .org.bd, .net.bd
    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (/^(?:com|net|org|gov|edu|co|ac)\.[a-z]{2}$/i.test(lastTwo) && parts.length >= 3) {
        return parts.slice(-3).join('.');
    }
    return parts.slice(-2).join('.');
};

const normalizeStem = (rawFilename: string): string => {
    let base = rawFilename.toLowerCase();
    try {
        base = decodeURIComponent(base);
    } catch {
        // Keep raw if percent-encoding is malformed
    }
    base = base.replace(/\.(?:jpe?g|png|webp|avif|gif|bmp)$/i, '');
    // Repeatedly peel common variant prefixes/suffixes (e.g. og_photo-800x450-wm -> photo)
    for (let i = 0; i < 3; i++) {
        const next = base
            .replace(VARIANT_PREFIX_REGEX, '')
            .replace(VARIANT_SUFFIX_REGEX, '')
            .replace(/^[-_.]+|[-_.]+$/g, '');
        if (next === base) break;
        base = next;
    }
    return base;
};

const getCanonicalImageInfo = (rawUrl: string | null | undefined): CanonicalImageInfo | null => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const unwrapped = unwrapProxiedImageUrl(rawUrl);
    if (!unwrapped || unwrapped.startsWith('data:') || unwrapped.startsWith('blob:')) return null;

    const withoutQuery = unwrapped.split('#')[0].split('?')[0].replace(/\/+$/, '');
    if (!withoutQuery) return null;

    let rootDomain = '';
    let pathname = withoutQuery.toLowerCase();

    try {
        const parsed = new URL(unwrapped);
        rootDomain = getRootDomain(parsed.hostname);
        pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    } catch {
        // Relative URL fallback
        pathname = withoutQuery.toLowerCase();
    }

    const signature = rootDomain
        ? `${rootDomain}${pathname}`
        : withoutQuery.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase();

    const lastSegment = pathname.split('/').pop() || '';
    const stem = normalizeStem(lastSegment);

    return { signature, rootDomain, pathname, stem };
};

export const isSocialOrFramedImageUrl = (
    rawUrl: string | null | undefined,
    options: { sourceId?: string | null; articleUrl?: string | null } = {}
): boolean => {
    if (!rawUrl) return false;
    const info = getCanonicalImageInfo(rawUrl);
    if (!info) return false;

    const lastSegment = (info.pathname.split('/').pop() || '').replace(/\.(?:jpe?g|png|webp|avif|gif)$/i, '');
    if (
        SOCIAL_FRAME_PATH_REGEX.test(info.pathname) ||
        SOCIAL_FRAME_PREFIX_REGEX.test(lastSegment) ||
        SOCIAL_FRAME_SUFFIX_REGEX.test(lastSegment)
    ) {
        return true;
    }

    const sourceId = (options.sourceId || '').toLowerCase();
    if (sourceId && SOCIAL_FRAMED_OG_SOURCE_IDS.has(sourceId)) {
        return true;
    }
    if (info.rootDomain && SOCIAL_FRAMED_OG_HOSTS_REGEX.test(info.rootDomain)) {
        return true;
    }
    if (options.articleUrl) {
        try {
            const articleHost = new URL(options.articleUrl).hostname.toLowerCase();
            if (SOCIAL_FRAMED_OG_HOSTS_REGEX.test(articleHost)) {
                return true;
            }
        } catch {
            // Ignore malformed article URL
        }
    }

    return false;
};

const hasExplicitSocialFrameMarker = (rawUrl: string | null | undefined): boolean => {
    if (!rawUrl) return false;
    const info = getCanonicalImageInfo(rawUrl);
    if (!info) return false;
    const lastSegment = (info.pathname.split('/').pop() || '').replace(/\.(?:jpe?g|png|webp|avif|gif)$/i, '');
    return (
        SOCIAL_FRAME_PATH_REGEX.test(info.pathname) ||
        SOCIAL_FRAME_PREFIX_REGEX.test(lastSegment) ||
        SOCIAL_FRAME_SUFFIX_REGEX.test(lastSegment)
    );
};

const isThumbnailOrTinyImage = (img: Element, src: string): boolean => {
    const w = Number.parseInt(img.getAttribute('width') || '', 10);
    const h = Number.parseInt(img.getAttribute('height') || '', 10);
    if ((Number.isFinite(w) && w > 0 && w <= 120) || (Number.isFinite(h) && h > 0 && h <= 120)) {
        return true;
    }
    const info = getCanonicalImageInfo(src);
    if (!info) return true;
    const lastSegment = (info.pathname.split('/').pop() || '').replace(/\.(?:jpe?g|png|webp|avif|gif)$/i, '');
    return THUMBNAIL_URL_REGEX.test(info.pathname) || THUMBNAIL_URL_REGEX.test(lastSegment);
};

const isSameImageAsset = (a: CanonicalImageInfo | null, b: CanonicalImageInfo | null): boolean => {
    if (!a || !b) return false;

    // 1. Exact normalized URL match (ignores protocol, query params, www/subdomain, trailing slash)
    if (a.signature && a.signature === b.signature) {
        return true;
    }

    // 2. Canonical filename stem match (ignores /SM/, /og/, -og, _fb, -800x450, etc.)
    if (!a.stem || !b.stem || GENERIC_STEMS.has(a.stem) || GENERIC_STEMS.has(b.stem)) {
        return false;
    }

    const sameDomain = Boolean(a.rootDomain && b.rootDomain && a.rootDomain === b.rootDomain);
    if (sameDomain && a.stem.length >= 6 && a.stem === b.stem) {
        return true;
    }
    if (a.stem.length >= 10 && a.stem === b.stem) {
        return true;
    }

    return false;
};

const isPhotoCaptionNode = (el: Element | null | undefined): boolean => {
    if (el?.nodeType !== 1) return false;
    if (el.querySelector('img, video, audio, table')) return false;
    const tag = (el.tagName || '').toUpperCase();
    const cls = (el.getAttribute('class') || '').toLowerCase();
    if (tag === 'FIGCAPTION' || /caption|credit|photo-credit|img-cap|css-19g7urm/.test(cls)) {
        return true;
    }
    const txt = normalizeBanglaText(el.textContent);
    if (!txt || txt.length > 90) return false;
    return PHOTO_CAPTION_REGEX.test(txt);
};

const getPrecedingProseLength = (root: Element, targetImg: Element): number => {
    const doc = root.ownerDocument;
    if (!doc || typeof doc.createTreeWalker !== 'function') return 0;

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let total = 0;
    let node = walker.nextNode();
    while (node) {
        const position = targetImg.compareDocumentPosition(node);
        // Stop once we reach or pass the target image in document order
        if (!(position & Node.DOCUMENT_POSITION_PRECEDING)) {
            break;
        }
        const parentEl = node.parentElement;
        if (parentEl && !isPhotoCaptionNode(parentEl) && !parentEl.closest('figcaption')) {
            const text = normalizeBanglaText(node.textContent);
            if (text && !PHOTO_CAPTION_REGEX.test(text)) {
                total += text.length;
                if (total >= 80) return total;
            }
        }
        node = walker.nextNode();
    }
    return total;
};

const getBestCandidateSrc = (img: Element): string => {
    const src = (img.getAttribute('src') || '').trim();
    if (src && !src.startsWith('data:')) return src;
    const dataSrc = (img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || '').trim();
    if (dataSrc && !dataSrc.startsWith('data:')) return dataSrc;
    const srcset = (img.getAttribute('srcset') || img.getAttribute('data-srcset') || '').trim();
    if (srcset) {
        const first = srcset.split(',')[0]?.trim().split(/\s+/)[0] || '';
        if (first && !first.startsWith('data:')) return first;
    }
    return '';
};

const removeImageWithWrapperAndCaption = (img: Element, root: Element): void => {
    let target: Element =
        img.closest('figure, picture, .image-container, .wp-block-image, .css-1qn0xuy, .story-element-image') ||
        img;

    // If the image sits inside a simple wrapper (<p>, <a>, <div>) containing no substantive text, remove that wrapper too
    while (
        target.parentElement &&
        target.parentElement !== root &&
        /^(?:A|P|DIV|SPAN)$/.test(target.parentElement.tagName)
    ) {
        const parent = target.parentElement;
        const parentText = normalizeBanglaText(parent.textContent);
        const mediaCount = parent.querySelectorAll('img, video, audio, table').length;
        if (mediaCount === 1 && (!parentText || parentText.length <= 90 && isPhotoCaptionNode(parent))) {
            target = parent;
        } else if (mediaCount === 1 && !parentText) {
            target = parent;
        } else {
            break;
        }
    }

    const next = target.nextElementSibling;
    if (
        next &&
        (next.classList.contains('css-19g7urm') ||
            next.querySelector('.css-19g7urm') ||
            isPhotoCaptionNode(next))
    ) {
        next.remove();
    }

    let parent = target.parentElement;
    target.remove();

    while (parent && parent !== root) {
        if (
            !normalizeBanglaText(parent.textContent) &&
            !parent.querySelector('img, video, audio, table, figure')
        ) {
            const nextParent = parent.parentElement;
            parent.remove();
            parent = nextParent;
        } else {
            break;
        }
    }
};

/**
 * Deduplicates images between the article hero/lead image and the article body,
 * removes duplicate images repeated within the body itself, and promotes a clean
 * leading in-article image over a social/sponsor-bannered og:image (such as
 * RisingBD's Walton-framed share image) when safe.
 */
export const deduplicateArticleImages = (
    html: string,
    leadImageUrl: string | null | undefined,
    options: DeduplicateArticleImagesOptions = {}
): DeduplicateArticleImagesResult => {
    const rawLeadInput = (leadImageUrl || '').trim() || null;
    const cleanLeadInput = rawLeadInput && !/placeholder-news\.jpg/i.test(rawLeadInput)
        ? rawLeadInput
        : null;
    if (!html?.includes('<img')) {
        return { html, leadImage: cleanLeadInput, removedCount: 0, promotedBodyImage: false };
    }

    const { sourceId = null, articleUrl = null, preferCleanBodyLead = true } = options;
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const root = doc.body;
    if (!root) {
        return { html, leadImage: cleanLeadInput, removedCount: 0, promotedBodyImage: false };
    }

    const leadInfo = getCanonicalImageInfo(cleanLeadInput);
    const images = Array.from(root.querySelectorAll('img'));
    const isQtGallery = root.querySelectorAll('figure.qt-figure').length > 2;
    const leadLooksFramed = isSocialOrFramedImageUrl(cleanLeadInput, { sourceId, articleUrl });

    let effectiveLead = cleanLeadInput;
    let promotedBodyImage = false;
    let removedCount = 0;
    let seenFirstSubstantiveImage = false;
    const seenBodyAssets: CanonicalImageInfo[] = [];

    images.forEach((img, index) => {
        if (!root.contains(img)) return;

        const src = getBestCandidateSrc(img);
        const dataSrc = (img.getAttribute('data-src') || '').trim();
        const srcInfo = getCanonicalImageInfo(src);
        const dataInfo = getCanonicalImageInfo(dataSrc);
        const primaryInfo = srcInfo || dataInfo;

        const isTinyOrThumb = src ? isThumbnailOrTinyImage(img, src) : true;
        const isFirstSubstantive = !seenFirstSubstantiveImage && !isTinyOrThumb;
        if (isFirstSubstantive) {
            seenFirstSubstantiveImage = true;
        }

        const matchesLead =
            (leadInfo && (isSameImageAsset(srcInfo, leadInfo) || isSameImageAsset(dataInfo, leadInfo)));

        const isQtSubsequent = Boolean(img.closest('figure.qt-figure') && !isFirstSubstantive && index > 0);
        const isFirstForceDedup =
            (sourceId === 'bbc-bangla' || sourceId === 'channel-i') && index === 0 && Boolean(cleanLeadInput);

        // An image sitting before substantive prose right under the headline + hero image
        // is almost always a repeated lead photo (even when the portal gave og:image a different filename/frame).
        const isPreProseLeadingImage =
            isFirstSubstantive &&
            !isQtGallery &&
            Boolean(cleanLeadInput) &&
            getPrecedingProseLength(root, img) < 50;

        if (!isQtSubsequent && (matchesLead || isFirstForceDedup || isPreProseLeadingImage)) {
            // If the hero image is a social/sponsor-framed OG image and this body photo is clean,
            // promote the clean body photo to be the hero image instead of showing the ad frame!
            if (
                preferCleanBodyLead &&
                !promotedBodyImage &&
                leadLooksFramed &&
                src &&
                !hasExplicitSocialFrameMarker(src) &&
                !isTinyOrThumb &&
                src !== cleanLeadInput
            ) {
                effectiveLead = src;
                promotedBodyImage = true;
            }

            removeImageWithWrapperAndCaption(img, root);
            removedCount++;
            return;
        }

        // Deduplicate repeated copies of the exact same photo inside the article body itself
        if (primaryInfo && !isQtSubsequent) {
            const alreadySeen = seenBodyAssets.some((prev) => isSameImageAsset(primaryInfo, prev));
            if (alreadySeen) {
                removeImageWithWrapperAndCaption(img, root);
                removedCount++;
                return;
            }
            seenBodyAssets.push(primaryInfo);
        }
    });

    return {
        html: removedCount > 0 ? root.innerHTML : html,
        leadImage: effectiveLead,
        removedCount,
        promotedBodyImage,
    };
};
