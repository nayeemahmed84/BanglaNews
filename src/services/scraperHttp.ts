// Shared resilient HTTP fetching, proxy health tracking, challenge detection,
// charset decoding, and URL/image normalization utilities for all news scrapers.
import { logger } from './logger';

export interface ProxyProvider {
    id: string;
    buildUrl: (targetUrl: string) => string;
    extractText: (response: Response) => Promise<string>;
}

interface ProxyHealthState {
    failures: number;
    cooldownUntil: number;
}

export interface FetchResilientOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    proxyTimeoutMs?: number;
    accept?: string;
    validate?: (text: string) => boolean;
    retries?: number;
    providers?: ProxyProvider[];
    fetchImpl?: typeof fetch;
    correlationId?: string;
}

export const PROXY_PROVIDERS: ProxyProvider[] = [
    {
        id: 'corsproxy-io',
        buildUrl: (targetUrl: string) => `https://corsproxy.io/?${encodeURIComponent(targetUrl)}`,
        extractText: async (response: Response) => response.text(),
    },
    {
        id: 'codetabs',
        buildUrl: (targetUrl: string) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
        extractText: async (response: Response) => response.text(),
    },
    {
        id: 'allorigins-raw',
        buildUrl: (targetUrl: string) => `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
        extractText: async (response: Response) => response.text(),
    },
    {
        id: 'allorigins-json',
        buildUrl: (targetUrl: string) => `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
        extractText: async (response: Response) => {
            const data = (await response.json()) as { contents?: unknown } | null;
            return typeof data?.contents === 'string' ? data.contents : '';
        },
    },
    {
        id: 'thingproxy',
        buildUrl: (targetUrl: string) => `https://thingproxy.freeboard.io/fetch/${encodeURIComponent(targetUrl)}`,
        extractText: async (response: Response) => response.text(),
    },
];

const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
];

export const getBrowserHeaders = (accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', attempt = 0) => ({
    'User-Agent': USER_AGENTS[attempt % USER_AGENTS.length],
    'Accept': accept,
    'Accept-Language': 'bn-BD,bn;q=0.9,en-US;q=0.8,en;q=0.7',
    'Cache-Control': 'no-cache',
});

// Proxy health tracking (lightweight circuit breaker so dead/rate-limited proxies don't slow down fetches)
const PROXY_COOLDOWN_MS = 90 * 1000;
const PROXY_FAILURE_THRESHOLD = 2;
const proxyHealth = new Map<string, ProxyHealthState>();

export const resetProxyHealth = (): void => {
    proxyHealth.clear();
};

const recordProxySuccess = (proxyId: string): void => {
    proxyHealth.set(proxyId, { failures: 0, cooldownUntil: 0 });
};

const recordProxyFailure = (proxyId: string, now = Date.now()): void => {
    const prev = proxyHealth.get(proxyId) || { failures: 0, cooldownUntil: 0 };
    const failures = prev.failures + 1;
    const cooldownUntil = failures >= PROXY_FAILURE_THRESHOLD ? now + PROXY_COOLDOWN_MS : prev.cooldownUntil;
    proxyHealth.set(proxyId, { failures, cooldownUntil });
};

const getOrderedProxies = (providers: ProxyProvider[] = PROXY_PROVIDERS, now = Date.now()): ProxyProvider[] => {
    const healthy: ProxyProvider[] = [];
    const cooling: ProxyProvider[] = [];
    for (const provider of providers) {
        const state = proxyHealth.get(provider.id);
        if (state && state.cooldownUntil > now) {
            cooling.push(provider);
        } else {
            healthy.push(provider);
        }
    }
    // Always fall back to cooling proxies if all proxies are currently in cooldown
    return healthy.length > 0 ? healthy : cooling;
};

export const createAbortError = (): Error => {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
};

export const isAbortError = (err: unknown): boolean =>
    Boolean(err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'AbortError');

export const createLinkedController = (
    externalSignal: AbortSignal | undefined,
    timeoutMs: number
): { controller: AbortController; cleanup: () => void } => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();

    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort();
        } else {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }

    const cleanup = () => {
        clearTimeout(timeoutId);
        if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    };

    return { controller, cleanup };
};

// Detect bot challenges, CAPTCHA gates, proxy error pages, and empty shells
const BLOCKED_PAGE_PATTERNS = [
    /<title[^>]*>\s*(just a moment|attention required|access denied|403 forbidden|404 not found|502 bad gateway|503 service|error \d{3})/i,
    /cf-browser-verification|challenge-platform|__cf_chl_opt|turnstile\/v0\/api\.js/i,
    /checking your browser before accessing/i,
    /enable javascript and cookies to continue/i,
    /please verify you are a human|captcha-delivery|g-recaptcha/i,
    /ray id:\s*[a-f0-9]+/i,
];

export const isBlockedOrErrorHtml = (text: string | null | undefined): boolean => {
    if (!text || typeof text !== 'string') return true;
    const trimmed = text.trim();
    if (trimmed.length < 120) return true;

    // Only treat as blocked if the page is relatively short (real articles might mention "captcha" or "403")
    const headSample = trimmed.slice(0, 6000);
    const looksLikeChallenge = BLOCKED_PAGE_PATTERNS.some((pattern) => pattern.test(headSample));
    if (looksLikeChallenge && trimmed.length < 25000) {
        return true;
    }

    // Proxy JSON error envelopes mistakenly returned with 200 OK
    if (trimmed.startsWith('{') && /"(error|message)"\s*:/i.test(trimmed) && !trimmed.includes('<html')) {
        return true;
    }

    return false;
};

export const isValidFeedPayload = (text: string | null | undefined): boolean => {
    if (!text || typeof text !== 'string') return false;
    const trimmed = text.trim();
    if (trimmed.length < 50) return false;
    return /<(rss|feed|rdf:rdf|channel|item|entry)\b/i.test(trimmed);
};

export const isValidHtmlPayload = (text: string | null | undefined): boolean => {
    if (!text || typeof text !== 'string') return false;
    if (isBlockedOrErrorHtml(text)) return false;
    return /<(html|head|body|article|main|div|p|section|script)\b/i.test(text);
};

// Decode response bytes respecting Content-Type charset (handles non-UTF8 legacy sites)
export const decodeResponseText = async (response: Response): Promise<string> => {
    try {
        if (typeof response.arrayBuffer === 'function' && typeof TextDecoder !== 'undefined') {
            const buffer = await response.arrayBuffer();
            const contentType = response.headers?.get?.('content-type') || '';
            const charsetMatch = contentType.match(/charset\s*=\s*["']?([^;\s"']+)/i);
            let charset = charsetMatch ? charsetMatch[1].trim().toLowerCase() : 'utf-8';

            if (charset === 'utf8') charset = 'utf-8';

            let decoded;
            try {
                decoded = new TextDecoder(charset, { fatal: false }).decode(buffer);
            } catch {
                decoded = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
            }

            // If no charset header was given, inspect HTML <meta charset>
            if (!charsetMatch) {
                const metaMatch = decoded.slice(0, 2048).match(/<meta[^>]+charset=["']?\s*([a-zA-Z0-9_-]+)/i);
                const metaCharset = metaMatch ? metaMatch[1].trim().toLowerCase() : null;
                if (metaCharset && metaCharset !== 'utf-8' && metaCharset !== 'utf8') {
                    try {
                        decoded = new TextDecoder(metaCharset, { fatal: false }).decode(buffer);
                    } catch {
                        // keep UTF-8 decode
                    }
                }
            }

            return decoded.replace(/^\uFEFF/, '');
        }
    } catch {
        // Fallback to standard response.text()
    }
    const text = await response.text();
    return typeof text === 'string' ? text.replace(/^\uFEFF/, '') : '';
};

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 524]);

interface DirectTauriOptions {
    signal?: AbortSignal;
    timeoutMs: number;
    accept?: string;
    validate?: (text: string) => boolean;
    retries?: number;
}

const fetchDirectTauri = async (
    url: string,
    { signal, timeoutMs, accept, validate, retries = 1 }: DirectTauriOptions
): Promise<string | null> => {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');

    for (let attempt = 0; attempt <= retries; attempt++) {
        if (signal?.aborted) throw createAbortError();

        const { controller, cleanup } = createLinkedController(signal, timeoutMs);
        try {
            const response = await tauriFetch(url, {
                method: 'GET',
                headers: getBrowserHeaders(accept, attempt),
                signal: controller.signal,
            });

            if (response.ok) {
                const text = await decodeResponseText(response);
                if (!validate || validate(text)) {
                    return text;
                }
                // Blocked/invalid content on first attempt -> retry with rotated UA
            } else if (!RETRYABLE_STATUSES.has(response.status) && response.status !== 403) {
                return null;
            }
        } catch {
            if (signal?.aborted) throw createAbortError();
            if (attempt >= retries) return null;
        } finally {
            cleanup();
        }

        if (attempt < retries) {
            await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
        }
    }

    return null;
};

interface ProxyRaceOptions {
    signal?: AbortSignal;
    timeoutMs: number;
    accept?: string;
    validate?: (text: string) => boolean;
    providers?: ProxyProvider[];
    fetchImpl?: typeof fetch;
}

const fetchViaProxyRace = async (
    url: string,
    {
        signal,
        timeoutMs,
        accept,
        validate,
        providers = PROXY_PROVIDERS,
        fetchImpl,
    }: ProxyRaceOptions
): Promise<string | null> => {
    const fetchFn = fetchImpl
        || ((typeof window !== 'undefined' && typeof window.fetch === 'function')
            ? window.fetch.bind(window)
            : globalThis.fetch);

    if (typeof fetchFn !== 'function') return null;

    const ordered = getOrderedProxies(providers);
    // Race up to 3 healthiest proxies first; if all fail, race the remaining ones
    const batches = [ordered.slice(0, 3), ordered.slice(3)].filter((batch) => batch.length > 0);

    for (const batch of batches) {
        if (signal?.aborted) throw createAbortError();

        const attempts = batch.map(async (provider) => {
            const { controller, cleanup } = createLinkedController(signal, timeoutMs);
            try {
                const proxyUrl = provider.buildUrl(url);
                const response = await fetchFn(proxyUrl, {
                    signal: controller.signal,
                    headers: accept ? { Accept: accept } : undefined,
                });

                if (!response.ok) {
                    recordProxyFailure(provider.id);
                    throw new Error(`Proxy ${provider.id} HTTP ${response.status}`);
                }

                const text = (await provider.extractText(response)).replace(/^\uFEFF/, '');
                if (!text || (validate && !validate(text))) {
                    recordProxyFailure(provider.id);
                    throw new Error(`Proxy ${provider.id} invalid payload`);
                }

                recordProxySuccess(provider.id);
                return text;
            } catch (err) {
                if (!isAbortError(err)) {
                    recordProxyFailure(provider.id);
                }
                throw err;
            } finally {
                cleanup();
            }
        });

        try {
            return await Promise.any(attempts);
        } catch {
            if (signal?.aborted) throw createAbortError();
            // Try next batch
        }
    }

    return null;
};

/**
 * Resilient URL fetcher:
 * 1. In Tauri desktop, tries native HTTP with UA rotation & retry first (fast, no CORS proxy limits)
 * 2. Falls back to concurrent proxy racing with payload validation & proxy health tracking
 */
export const fetchResilientText = async (
    url: string | null | undefined,
    options: FetchResilientOptions = {}
): Promise<string | null> => {
    if (!url) return null;
    const {
        signal,
        timeoutMs = 8000,
        proxyTimeoutMs = Math.min(timeoutMs, 7000),
        accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        validate = isValidHtmlPayload,
        retries = 1,
        providers = PROXY_PROVIDERS,
        fetchImpl,
        correlationId,
    } = options;

    const reqId = correlationId ?? logger.generateCorrelationId('fetch');
    const log = logger.createChildLogger({ correlationId: reqId, url });
    const startedAt = Date.now();
    log.debug('Starting resilient HTTP request');

    if (signal?.aborted) throw createAbortError();

    // 1. Direct Tauri fetch (desktop app)
    if (
        !fetchImpl &&
        typeof window !== 'undefined' &&
        (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    ) {
        const direct = await fetchDirectTauri(url, {
            signal,
            timeoutMs,
            accept,
            validate,
            retries,
        });
        if (direct) {
            log.info('Completed HTTP request via Tauri direct', {
                durationMs: Date.now() - startedAt,
                bytes: direct.length,
            });
            return direct;
        }
        if (signal?.aborted) throw createAbortError();
    }

    // 2. Concurrent proxy race with health tracking & validation
    const result = await fetchViaProxyRace(url, {
        signal,
        timeoutMs: proxyTimeoutMs,
        accept,
        validate,
        providers,
        fetchImpl,
    });
    if (result) {
        log.info('Completed HTTP request via proxy', {
            durationMs: Date.now() - startedAt,
            bytes: result.length,
        });
    } else {
        log.warn('HTTP request returned empty/failed', {
            durationMs: Date.now() - startedAt,
        });
    }
    return result;
};

// Resolve relative, protocol-relative, or root-relative URLs safely against a base URL
export const resolveUrl = (candidate: string | null | undefined, baseUrl?: string | null): string | null => {
    if (!candidate || typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:') || trimmed.startsWith('#')) {
        return null;
    }
    if (trimmed.startsWith('//')) {
        return `https:${trimmed}`;
    }
    try {
        return baseUrl ? new URL(trimmed, baseUrl).href : new URL(trimmed).href;
    } catch {
        return null;
    }
};

// Pick the highest-resolution valid URL from a srcset attribute
export const pickBestSrcsetUrl = (srcset: string | null | undefined, baseUrl?: string | null): string | null => {
    if (!srcset || typeof srcset !== 'string') return null;
    const candidates = srcset
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
            const tokens = part.split(/\s+/);
            const rawUrl = tokens[0];
            const descriptor = tokens[1] || '';
            let weight = 1;
            if (descriptor.endsWith('w')) {
                weight = parseInt(descriptor, 10) || 1;
            } else if (descriptor.endsWith('x')) {
                weight = (parseFloat(descriptor) || 1) * 1000;
            }
            return { url: resolveUrl(rawUrl, baseUrl), weight };
        })
        .filter((item): item is { url: string; weight: number } => Boolean(item.url));

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.weight - a.weight);
    return candidates[0].url;
};

const JUNK_IMAGE_PATTERNS = [
    /logo/i,
    /favicon/i,
    /sprite/i,
    /avatar/i,
    /placeholder/i,
    /tracker|pixel|beacon|spacer/i,
    /1x1|blank\.(gif|png|jpg)|transparent\.(gif|png)/i,
    /loading\.(gif|svg|png)|spinner/i,
    /\.svg(\?|$)/i,
];

export const isLikelyJunkImageUrl = (url: string | null | undefined): boolean => {
    if (!url || typeof url !== 'string') return true;
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith('data:')) return true;
    return JUNK_IMAGE_PATTERNS.some((pattern) => pattern.test(trimmed));
};

// Extract the best real image URL from an <img> or <picture> element, handling lazy-loading
export const extractBestImgSrc = (imgEl: Element | null | undefined, baseUrl?: string | null): string | null => {
    if (!imgEl) return null;

    const lazyAttrs = [
        'data-src',
        'data-lazy-src',
        'data-original',
        'data-orig-file',
        'data-large-file',
        'data-full-url',
        'data-url',
        'data-img-src',
        'data-image',
        'src',
    ];

    for (const attr of lazyAttrs) {
        const val = imgEl.getAttribute?.(attr);
        const resolved = resolveUrl(val, baseUrl);
        if (resolved && !isLikelyJunkImageUrl(resolved)) {
            return resolved;
        }
    }

    const srcsetAttrs = ['data-srcset', 'data-lazy-srcset', 'srcset'];
    for (const attr of srcsetAttrs) {
        const val = imgEl.getAttribute?.(attr);
        const best = pickBestSrcsetUrl(val, baseUrl);
        if (best && !isLikelyJunkImageUrl(best)) {
            return best;
        }
    }

    // Check enclosing <picture><source>
    const picture = imgEl.closest?.('picture');
    if (picture) {
        const sources = picture.querySelectorAll('source[srcset], source[data-srcset]');
        for (const source of sources) {
            const best = pickBestSrcsetUrl(
                source.getAttribute('data-srcset') || source.getAttribute('srcset'),
                baseUrl
            );
            if (best && !isLikelyJunkImageUrl(best)) {
                return best;
            }
        }
    }

    return null;
};

// Hydrate lazy-loaded images (including <noscript> fallbacks) and resolve relative URLs inside a parsed DOM root
export const normalizeDomUrlsAndImages = (
    root: Document | Element | null | undefined,
    baseUrl?: string | null
): void => {
    if (!root) return;
    const ownerDoc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);

    // 1. Hydrate images hidden inside <noscript> fallbacks before <noscript> tags are stripped
    if (typeof DOMParser !== 'undefined') {
        const noscriptParser = new DOMParser();
        Array.from(root.querySelectorAll('noscript')).forEach((ns) => {
            const rawHtml = (ns.textContent || ns.innerHTML || '').trim();
            if (!rawHtml || !rawHtml.includes('<img')) return;

            try {
                const parsed = noscriptParser.parseFromString(rawHtml, 'text/html');
                const nsImg = parsed.querySelector('img');
                const bestSrc = extractBestImgSrc(nsImg, baseUrl);
                if (!bestSrc) return;

                const container = ns.closest('figure, picture') || ns.parentElement;
                const existingImg = container?.querySelector('img');
                const nsAlt = nsImg?.getAttribute('alt');
                if (existingImg && !extractBestImgSrc(existingImg, baseUrl)) {
                    existingImg.setAttribute('src', bestSrc);
                    if (!existingImg.getAttribute('alt') && nsAlt) {
                        existingImg.setAttribute('alt', nsAlt);
                    }
                    existingImg.removeAttribute('srcset');
                    existingImg.removeAttribute('data-srcset');
                    existingImg.removeAttribute('loading');
                } else if (!existingImg && ns.parentNode && ownerDoc) {
                    const replacement = ownerDoc.createElement('img');
                    replacement.setAttribute('src', bestSrc);
                    if (nsAlt) {
                        replacement.setAttribute('alt', nsAlt);
                    }
                    ns.parentNode.insertBefore(replacement, ns);
                }
            } catch {
                // ignore malformed noscript HTML
            }
        });
    }

    // 2. Hydrate <picture> elements that have <source> but no <img>
    Array.from(root.querySelectorAll('picture')).forEach((picture) => {
        if (picture.querySelector('img')) return;
        const sources = picture.querySelectorAll('source[srcset], source[data-srcset]');
        for (const source of sources) {
            const best = pickBestSrcsetUrl(
                source.getAttribute('data-srcset') || source.getAttribute('srcset'),
                baseUrl
            );
            if (best && !isLikelyJunkImageUrl(best) && ownerDoc) {
                const img = ownerDoc.createElement('img');
                img.setAttribute('src', best);
                picture.appendChild(img);
                break;
            }
        }
    });

    // 3. Normalize all <img> tags and remove unresolvable placeholders (along with empty <figure> wrappers)
    Array.from(root.querySelectorAll('img')).forEach((img) => {
        const bestSrc = extractBestImgSrc(img, baseUrl);
        if (bestSrc) {
            img.setAttribute('src', bestSrc);
            img.removeAttribute('srcset');
            img.removeAttribute('data-srcset');
            img.removeAttribute('loading');
        } else {
            const rawSrc = (img.getAttribute('src') || '').trim();
            if (!rawSrc || rawSrc.startsWith('data:') || isLikelyJunkImageUrl(rawSrc)) {
                const figure = img.closest('figure');
                img.remove();
                if (figure && !figure.querySelector('img, video, audio, table')) {
                    figure.remove();
                }
            }
        }
    });

    if (baseUrl) {
        root.querySelectorAll('a[href]').forEach((a) => {
            const resolved = resolveUrl(a.getAttribute('href'), baseUrl);
            if (resolved) {
                a.setAttribute('href', resolved);
            }
        });
    }
};
