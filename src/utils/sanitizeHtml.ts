import DOMPurify from 'dompurify';
import type { Config } from 'dompurify';

export interface PurifierLike {
    sanitize: (dirty: string, cfg?: Config) => string | Node;
    isSupported?: boolean;
    addHook?: (
        hookName: 'afterSanitizeAttributes',
        cb: (currentNode: Element) => void
    ) => void;
}

export type PurifierInput = PurifierLike | ((window: Window) => PurifierLike);

export interface SanitizeArticleHtmlOptions {
    purifier?: PurifierInput;
}

export interface SanitizeArticleHtmlResult {
    html: string;
    ok: boolean;
    error: unknown;
}

/**
 * Documented HTML allowlist for remote and cached news article markup.
 *
 * Keeps semantic article structure (paragraphs, headings, lists, quotes, tables,
 * links, figures, captions, and images) while stripping executable elements,
 * inline styles, data-* attributes, event handlers, and unsafe URL protocols.
 */
export const SAFE_HREF_REGEX = /^(?:(?:https?|mailto|tel):|\/(?!\/)|#)/i;
export const SAFE_IMAGE_URI_REGEX = /^(?:https?:|\/(?!\/))/i;
// DOMPurify evaluates ALLOWED_URI_REGEXP on non-URI-safe attributes (like target, loading, decoding),
// so it must allow plain non-scheme values while restricting URI schemes to http/https/mailto/tel.
export const SAFE_URI_REGEX = /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i;

export const ARTICLE_SANITIZE_CONFIG = Object.freeze({
    ALLOWED_TAGS: [
        'p', 'br', 'hr',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li',
        'blockquote', 'pre', 'code',
        'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'small', 'sub', 'sup',
        'span', 'div', 'section', 'article',
        'a',
        'figure', 'figcaption', 'img', 'picture', 'source',
        'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'
    ],
    ALLOWED_ATTR: [
        'href', 'target', 'rel', 'title',
        'src', 'srcset', 'sizes', 'alt', 'width', 'height', 'loading', 'decoding',
        'class', 'dir', 'lang', 'colspan', 'rowspan'
    ],
    FORBID_TAGS: [
        'script', 'style', 'iframe', 'object', 'embed',
        'form', 'input', 'button', 'textarea', 'select',
        'svg', 'math', 'meta', 'link', 'base'
    ],
    FORBID_ATTR: ['style', 'autoplay'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: SAFE_URI_REGEX
});

const sanitizeSrcset = (value: string | null): string => {
    if (!value || typeof value !== 'string') return '';
    const safeCandidates = value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .filter((entry) => {
            const [url] = entry.split(/\s+/);
            return Boolean(url) && SAFE_IMAGE_URI_REGEX.test(url);
        });
    return safeCandidates.join(', ');
};

const configuredPurifiers = new WeakSet<object>();

const getPurifier = (customPurifier?: PurifierInput): PurifierLike | null => {
    const candidate: PurifierInput = customPurifier || (DOMPurify as unknown as PurifierLike);
    let purifier: PurifierLike | null = null;

    if (typeof candidate === 'function' && typeof (candidate as unknown as PurifierLike).sanitize !== 'function') {
        if (typeof window !== 'undefined') {
            purifier = candidate(window);
        }
    } else {
        purifier = candidate as PurifierLike;
    }

    if (!purifier || typeof purifier.sanitize !== 'function' || purifier.isSupported === false) {
        return null;
    }

    if (typeof purifier.addHook === 'function' && !configuredPurifiers.has(purifier)) {
        purifier.addHook('afterSanitizeAttributes', (node: Element) => {
            if (!node || typeof node.getAttribute !== 'function') return;

            const tagName = (node.tagName || '').toUpperCase();

            if (tagName === 'A') {
                const href = (node.getAttribute('href') || '').trim();
                if (href && !SAFE_HREF_REGEX.test(href)) {
                    node.removeAttribute('href');
                }
                if (node.getAttribute('target') === '_blank') {
                    node.setAttribute('rel', 'noopener noreferrer');
                }
            }

            if (tagName === 'IMG' || tagName === 'SOURCE') {
                const src = (node.getAttribute('src') || '').trim();
                if (src && !SAFE_IMAGE_URI_REGEX.test(src)) {
                    node.removeAttribute('src');
                }

                if (node.hasAttribute('srcset')) {
                    const cleanedSrcset = sanitizeSrcset(node.getAttribute('srcset'));
                    if (cleanedSrcset) {
                        node.setAttribute('srcset', cleanedSrcset);
                    } else {
                        node.removeAttribute('srcset');
                    }
                }
            }
            if (tagName === 'VIDEO' || tagName === 'AUDIO') {
                node.removeAttribute('autoplay');
                node.setAttribute('muted', '');
                node.setAttribute('controls', '');
                node.setAttribute('preload', 'none');
            }
        });
        configuredPurifiers.add(purifier);
    }

    return purifier;
};

/**
 * Synchronously sanitizes article HTML and reports success/failure.
 * Never returns raw unsanitized HTML on error.
 */
export const sanitizeArticleHtmlResult = (
    html: unknown,
    options: SanitizeArticleHtmlOptions = {}
): SanitizeArticleHtmlResult => {
    if (html === null || html === undefined || html === '') {
        return { html: '', ok: true, error: null };
    }

    if (typeof html !== 'string') {
        return { html: '', ok: false, error: new TypeError('Article HTML must be a string') };
    }

    try {
        const purifier = getPurifier(options.purifier);
        if (!purifier) {
            throw new Error('DOMPurify is not available in this environment');
        }

        const clean = purifier.sanitize(html, {
            ...ARTICLE_SANITIZE_CONFIG,
            ALLOWED_TAGS: [...ARTICLE_SANITIZE_CONFIG.ALLOWED_TAGS],
            ALLOWED_ATTR: [...ARTICLE_SANITIZE_CONFIG.ALLOWED_ATTR],
            FORBID_TAGS: [...ARTICLE_SANITIZE_CONFIG.FORBID_TAGS],
            FORBID_ATTR: [...ARTICLE_SANITIZE_CONFIG.FORBID_ATTR]
        });
        return { html: typeof clean === 'string' ? clean : '', ok: true, error: null };
    } catch (error) {
        if (import.meta.env?.DEV) {
            console.error('[sanitizeArticleHtml] Failed to sanitize article HTML:', error);
        }
        return { html: '', ok: false, error };
    }
};

/**
 * Synchronously sanitizes article HTML. Returns an empty string if sanitization fails.
 */
export const sanitizeArticleHtml = (
    html: unknown,
    options: SanitizeArticleHtmlOptions = {}
): string => {
    return sanitizeArticleHtmlResult(html, options).html;
};
