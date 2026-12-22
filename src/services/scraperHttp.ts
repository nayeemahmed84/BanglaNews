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
    etag?: string | null;
    lastModified?: string | null;
}

export interface FetchResilientMetaResult {
    text: string | null;
    notModified: boolean;
    etag: string | null;
    lastModified: string | null;
    finalUrl?: string | null;
}

// Optional user-configured CORS proxy URL (e.g. a free Cloudflare Worker) for browser mode
let customProxyUrl: string | null = null;

export const setCustomProxyUrl = (url: string | null | undefined): void => {
    const trimmed = typeof url === 'string' ? url.trim() : '';
    if (!trimmed) {
        customProxyUrl = null;
        return;
    }
    try {
        const testUrl = trimmed.includes('{url}')
            ? trimmed.replace('{url}', encodeURIComponent('https://example.com'))
            : `${trimmed}${encodeURIComponent('https://example.com')}`;
        const parsed = new URL(testUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            customProxyUrl = trimmed;
            return;
        }
    } catch {
        // Invalid URL; ignore
    }
    customProxyUrl = null;
};

export const getCustomProxyUrl = (): string | null => customProxyUrl;

export const buildCustomProxyProvider = (templateUrl: string): ProxyProvider => ({
    id: 'custom-proxy',
    buildUrl: (targetUrl: string) =>
        templateUrl.includes('{url}')
            ? templateUrl.replace('{url}', encodeURIComponent(targetUrl))
            : `${templateUrl}${encodeURIComponent(targetUrl)}`,
    extractText: async (response: Response) => response.text(),
});

// Per-domain polite concurrency limiter (max 2 concurrent requests per host)
const MAX_CONCURRENT_PER_DOMAIN = 2;
const domainActiveCounts = new Map<string, number>();
const domainWaitQueues = new Map<string, Array<() => void>>();

const getHostKey = (url: string): string => {
    try {
        return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
        return 'unknown';
    }
};

export const withDomainRateLimit = async <T>(
    url: string,
    task: () => Promise<T>,
    signal?: AbortSignal
): Promise<T> => {
    if (signal?.aborted) throw createAbortError();
    const host = getHostKey(url);
    const active = domainActiveCounts.get(host) || 0;

    if (active >= MAX_CONCURRENT_PER_DOMAIN) {
        await new Promise<void>((resolve, reject) => {
            const queue = domainWaitQueues.get(host) || [];
            const onAbort = () => {
                const idx = queue.indexOf(releaseWaiter);
                if (idx >= 0) queue.splice(idx, 1);
                reject(createAbortError());
            };
            const releaseWaiter = () => {
                signal?.removeEventListener('abort', onAbort);
                resolve();
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            queue.push(releaseWaiter);
            domainWaitQueues.set(host, queue);
        });
    }

    domainActiveCounts.set(host, (domainActiveCounts.get(host) || 0) + 1);
    try {
        return await task();
    } finally {
        const nextCount = Math.max(0, (domainActiveCounts.get(host) || 1) - 1);
        if (nextCount === 0) {
            domainActiveCounts.delete(host);
        } else {
            domainActiveCounts.set(host, nextCount);
        }
        const queue = domainWaitQueues.get(host);
        if (queue && queue.length > 0) {
            const next = queue.shift();
            if (queue.length === 0) domainWaitQueues.delete(host);
            next?.();
        }
    }
};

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
        buildUrl: (targetUrl: string) => `https://thingproxy.freeboard.io/fetch/${targetUrl}`,
        extractText: async (response: Response) => response.text(),
    },
];

const USER_AGENTS = [
    // Honest desktop reader UA first: many Cloudflare-fronted news sites (e.g. bdnews24)
    // challenge spoofed Chrome UAs whose TLS fingerprint/Client Hints don't match,
    // while allowing standard HTTP readers straight through.
    'BanglaNews/1.0 (+desktop news reader)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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
const CHALLENGE_PAGE_PATTERNS = [
    /<title[^>]*>\s*(just a moment|attention required|checking your browser|ddos-guard|verify you are human)/i,
    /cf-browser-verification|challenge-platform|__cf_chl_opt|turnstile\/v0\/api\.js/i,
    /checking your browser before accessing/i,
    /performing security verification/i,
    /enable javascript and cookies to continue/i,
    /please verify you are a human|captcha-delivery|g-recaptcha/i,
    /ray id:\s*[a-f0-9]+/i,
];

const BLOCKED_PAGE_PATTERNS = [
    /<title[^>]*>\s*(just a moment|attention required|access denied|403 forbidden|404 not found|502 bad gateway|503 service|error \d{3})/i,
    ...CHALLENGE_PAGE_PATTERNS,
];

// Track hostnames that recently returned a Cloudflare/bot challenge so the UI
// can offer a one-click interactive verification window on Tauri desktop.
const CHALLENGE_HOST_TTL_MS = 10 * 60 * 1000;
const challengeDetectedHosts = new Map<string, number>();

export const markHostChallengeDetected = (urlOrHost: string | null | undefined, now = Date.now()): void => {
    if (!urlOrHost) return;
    const host = urlOrHost.includes('://')
        ? getHostKey(urlOrHost)
        : urlOrHost.replace(/^www\./i, '').trim().toLowerCase();
    if (!host || host === 'unknown') return;
    challengeDetectedHosts.set(host, now);
};

export const clearHostChallengeDetected = (urlOrHost: string | null | undefined): void => {
    if (!urlOrHost) return;
    const host = urlOrHost.includes('://')
        ? getHostKey(urlOrHost)
        : urlOrHost.replace(/^www\./i, '').trim().toLowerCase();
    if (!host || host === 'unknown') return;
    challengeDetectedHosts.delete(host);
};

export const wasHostChallengeDetected = (urlOrHost: string | null | undefined, now = Date.now()): boolean => {
    if (!urlOrHost) return false;
    const host = urlOrHost.includes('://')
        ? getHostKey(urlOrHost)
        : urlOrHost.replace(/^www\./i, '').trim().toLowerCase();
    if (!host || host === 'unknown') return false;
    const ts = challengeDetectedHosts.get(host);
    if (!ts) return false;
    if (now - ts > CHALLENGE_HOST_TTL_MS) {
        challengeDetectedHosts.delete(host);
        return false;
    }
    return true;
};

export const isChallengeHtml = (text: string | null | undefined): boolean => {
    if (!text || typeof text !== 'string') return false;
    const trimmed = text.trim();
    if (trimmed.length < 40) return false;
    const headSample = trimmed.slice(0, 6000);
    const looksLikeChallenge = CHALLENGE_PAGE_PATTERNS.some((pattern) => pattern.test(headSample));
    return looksLikeChallenge && trimmed.length < 30000;
};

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
    etag?: string | null;
    lastModified?: string | null;
}

const computeRetryDelayMs = (attempt: number, response?: Response): number => {
    const retryAfter = response?.headers?.get?.('retry-after');
    if (retryAfter) {
        const secs = Number(retryAfter);
        if (Number.isFinite(secs) && secs > 0) {
            return Math.min(secs * 1000, 4000);
        }
    }
    const base = 350 * Math.pow(2, attempt);
    const jitter = Math.floor(Math.random() * 200);
    return Math.min(base + jitter, 3500);
};

const fetchDirectTauri = async (
    url: string,
    { signal, timeoutMs, accept, validate, retries = 1, etag, lastModified }: DirectTauriOptions
): Promise<FetchResilientMetaResult | null> => {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');

    for (let attempt = 0; attempt <= retries; attempt++) {
        if (signal?.aborted) throw createAbortError();

        const { controller, cleanup } = createLinkedController(signal, timeoutMs);
        let lastResponse: Response | undefined;
        try {
            const headers: Record<string, string> = { ...getBrowserHeaders(accept, attempt) };
            if (etag) headers['If-None-Match'] = etag;
            if (lastModified) headers['If-Modified-Since'] = lastModified;
            if (etag || lastModified) {
                delete headers['Cache-Control'];
            }

            const response = await tauriFetch(url, {
                method: 'GET',
                headers,
                signal: controller.signal,
            });
            lastResponse = response;

            const resolvedFinalUrl = isHttpUrl(response.url) ? response.url : url;

            if (response.status === 304) {
                return {
                    text: null,
                    notModified: true,
                    etag: response.headers?.get?.('etag') || etag || null,
                    lastModified: response.headers?.get?.('last-modified') || lastModified || null,
                    finalUrl: resolvedFinalUrl,
                };
            }

            if (response.ok) {
                const text = await decodeResponseText(response);
                if (!validate || validate(text)) {
                    clearHostChallengeDetected(url);
                    return {
                        text,
                        notModified: false,
                        etag: response.headers?.get?.('etag') || null,
                        lastModified: response.headers?.get?.('last-modified') || null,
                        finalUrl: resolvedFinalUrl,
                    };
                }
                // Blocked/invalid content -> if attempt 0 hit a challenge, allow 1 retry with alternate UA
                if (isChallengeHtml(text)) {
                    markHostChallengeDetected(url);
                    if (attempt >= 1 || attempt >= retries) {
                        return null;
                    }
                }
            } else {
                const cfMitigated = (response.headers?.get?.('cf-mitigated') || '').toLowerCase();
                const serverHeader = (response.headers?.get?.('server') || '').toLowerCase();
                let challengeHit = false;
                if (
                    cfMitigated.includes('challenge') ||
                    ((response.status === 403 || response.status === 503) && serverHeader.includes('cloudflare'))
                ) {
                    markHostChallengeDetected(url);
                    challengeHit = true;
                } else if (response.status === 403 || response.status === 503) {
                    try {
                        const errBody = await decodeResponseText(response);
                        if (isChallengeHtml(errBody)) {
                            markHostChallengeDetected(url);
                            challengeHit = true;
                        }
                    } catch {
                        // ignore body read error
                    }
                }
                // On attempt 0, allow switching from honest reader UA -> browser UA (or vice versa)
                // once before short-circuiting a WAF challenge.
                if (challengeHit && (attempt >= 1 || attempt >= retries)) {
                    return null;
                }
                if (!RETRYABLE_STATUSES.has(response.status) && response.status !== 403) {
                    return null;
                }
            }
        } catch {
            if (signal?.aborted) throw createAbortError();
            if (attempt >= retries) return null;
        } finally {
            cleanup();
        }

        if (attempt < retries) {
            await new Promise((resolve) => setTimeout(resolve, computeRetryDelayMs(attempt, lastResponse)));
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
    etag?: string | null;
    lastModified?: string | null;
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
        etag,
        lastModified,
    }: ProxyRaceOptions
): Promise<FetchResilientMetaResult | null> => {
    const fetchFn = fetchImpl
        || ((typeof window !== 'undefined' && typeof window.fetch === 'function')
            ? window.fetch.bind(window)
            : globalThis.fetch);

    if (typeof fetchFn !== 'function') return null;

    const hasCustomProxy = Boolean(customProxyUrl && providers === PROXY_PROVIDERS);
    const orderedPublic = getOrderedProxies(providers);
    // Try user's custom proxy solo first (avoiding unnecessary public proxy requests),
    // then race up to 3 healthiest public proxies, then remaining public proxies.
    const batches = (hasCustomProxy
        ? [[buildCustomProxyProvider(customProxyUrl!)], orderedPublic.slice(0, 3), orderedPublic.slice(3)]
        : [orderedPublic.slice(0, 3), orderedPublic.slice(3)]
    ).filter((batch) => batch.length > 0);

    for (const batch of batches) {
        if (signal?.aborted) throw createAbortError();

        const raceAbortController = new AbortController();
        const onExternalAbort = () => raceAbortController.abort();
        if (signal) {
            signal.addEventListener('abort', onExternalAbort, { once: true });
        }

        const attempts = batch.map(async (provider) => {
            const { controller, cleanup } = createLinkedController(raceAbortController.signal, timeoutMs);
            try {
                const proxyUrl = provider.buildUrl(url);
                const reqHeaders: Record<string, string> = {};
                if (accept) reqHeaders.Accept = accept;
                if (provider.id === 'custom-proxy') {
                    if (etag) reqHeaders['If-None-Match'] = etag;
                    if (lastModified) reqHeaders['If-Modified-Since'] = lastModified;
                }
                const response = await fetchFn(proxyUrl, {
                    signal: controller.signal,
                    headers: Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
                });

                if (response.status === 304) {
                    recordProxySuccess(provider.id);
                    return {
                        text: null,
                        notModified: true,
                        etag: response.headers?.get?.('etag') || etag || null,
                        lastModified: response.headers?.get?.('last-modified') || lastModified || null,
                    };
                }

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
                return {
                    text,
                    notModified: false,
                    etag: response.headers?.get?.('etag') || null,
                    lastModified: response.headers?.get?.('last-modified') || null,
                };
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
            const winner = await Promise.any(attempts);
            // Cancel losing in-flight proxy requests immediately to free sockets and bandwidth
            raceAbortController.abort();
            return winner;
        } catch {
            if (signal?.aborted) throw createAbortError();
            // Try next batch
        } finally {
            if (signal) {
                signal.removeEventListener('abort', onExternalAbort);
            }
        }
    }

    return null;
};

/**
 * Resilient URL fetcher returning text plus HTTP cache metadata (ETag / Last-Modified / 304).
 */
export const fetchResilientTextWithMeta = async (
    url: string | null | undefined,
    options: FetchResilientOptions = {}
): Promise<FetchResilientMetaResult> => {
    const empty: FetchResilientMetaResult = { text: null, notModified: false, etag: null, lastModified: null, finalUrl: null };
    if (!url) return empty;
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
        etag,
        lastModified,
    } = options;

    const reqId = correlationId ?? logger.generateCorrelationId('fetch');
    const log = logger.createChildLogger({ correlationId: reqId, url });
    const startedAt = Date.now();
    log.debug('Starting resilient HTTP request');

    if (signal?.aborted) throw createAbortError();

    return withDomainRateLimit(url, async () => {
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
                etag,
                lastModified,
            });
            if (direct) {
                log.info('Completed HTTP request via Tauri direct', {
                    durationMs: Date.now() - startedAt,
                    notModified: direct.notModified,
                    bytes: direct.text?.length ?? 0,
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
            etag,
            lastModified,
        });
        if (result) {
            log.info('Completed HTTP request via proxy', {
                durationMs: Date.now() - startedAt,
                notModified: result.notModified,
                bytes: result.text?.length ?? 0,
            });
            return result;
        }
        log.warn('HTTP request returned empty/failed', {
            durationMs: Date.now() - startedAt,
        });
        return empty;
    }, signal);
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
    const res = await fetchResilientTextWithMeta(url, options);
    return res.text;
};

const isHttpUrl = (raw: string | null | undefined): raw is string => {
    if (!raw || typeof raw !== 'string') return false;
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
};

const getNormalizedOrigin = (raw: string | null | undefined): string | null => {
    if (!isHttpUrl(raw)) return null;
    try {
        return new URL(raw).origin.toLowerCase();
    } catch {
        return null;
    }
};

// Resolve relative, protocol-relative, or root-relative URLs safely against a base URL
export const resolveUrl = (candidate: string | null | undefined, baseUrl?: string | null): string | null => {
    if (!candidate || typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:') || trimmed.startsWith('#')) {
        return null;
    }
    if (trimmed.startsWith('//')) {
        try {
            return new URL(`https:${trimmed}`).href;
        } catch {
            return null;
        }
    }
    try {
        return baseUrl ? new URL(trimmed, baseUrl).href : new URL(trimmed).href;
    } catch {
        return null;
    }
};

/**
 * Determine the effective base URL for resolving relative links/images inside an HTML document.
 * Handles cross-host/subdomain redirects (e.g. www.thedailystar.net/bangla -> bangla.thedailystar.net)
 * both when HTTP `finalUrl` is available (direct Tauri fetch) and when fetched through a CORS proxy
 * (via `<base href>`, `<link rel="canonical">`, or `<meta property="og:url">`).
 */
export const resolveDocumentBaseUrl = (
    doc: Document | null | undefined,
    fallbackUrl?: string | null,
    finalUrl?: string | null
): string | null => {
    const safeFinal = isHttpUrl(finalUrl) ? finalUrl.trim() : null;
    const safeFallback = isHttpUrl(fallbackUrl) ? fallbackUrl.trim() : null;
    const httpBase = safeFinal || safeFallback;

    if (!doc) return httpBase;

    // 1. Explicit HTML <base href="..."> takes precedence per HTML specification
    const baseHref = doc.querySelector('base[href]')?.getAttribute('href')?.trim();
    if (baseHref) {
        const resolvedBase = resolveUrl(baseHref, httpBase);
        if (isHttpUrl(resolvedBase)) {
            return resolvedBase;
        }
    }

    // 2. If HTTP fetch followed a redirect to a different origin, trust finalUrl
    if (safeFinal && safeFallback && getNormalizedOrigin(safeFinal) !== getNormalizedOrigin(safeFallback)) {
        return safeFinal;
    }

    // 3. Check <link rel="canonical"> for canonical host/URL (essential when fetched via CORS proxies)
    const canonicalHref = doc.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim();
    if (canonicalHref) {
        const resolvedCanonical = resolveUrl(canonicalHref, httpBase);
        if (isHttpUrl(resolvedCanonical)) {
            if (!httpBase || getNormalizedOrigin(resolvedCanonical) !== getNormalizedOrigin(httpBase)) {
                return resolvedCanonical;
            }
        }
    }

    // 4. Fallback to <meta property="og:url"> when it reveals a different origin (e.g. subdomain redirect)
    const ogUrl = (
        doc.querySelector('meta[property="og:url"]')?.getAttribute('content') ||
        doc.querySelector('meta[name="og:url"]')?.getAttribute('content')
    )?.trim();
    if (ogUrl) {
        const resolvedOg = resolveUrl(ogUrl, httpBase);
        if (isHttpUrl(resolvedOg)) {
            const ogOrigin = getNormalizedOrigin(resolvedOg);
            if (!httpBase) {
                return resolvedOg;
            }
            if (ogOrigin && ogOrigin !== getNormalizedOrigin(httpBase)) {
                return `${ogOrigin}/`;
            }
        }
    }

    return httpBase;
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
    // Generic Google News G-logo returned as og:image on news.google.com redirect shells
    /lh3\.googleusercontent\.com\/J6_coFbogxhRI9iM864NL_liGXvsQp2AupsKei7z0cNNfDvGUmWUy20nuUhkREQyrpY4bEeIBuc/i,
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
