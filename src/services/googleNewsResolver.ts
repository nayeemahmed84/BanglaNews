// Resolves obfuscated Google News RSS redirect URLs (news.google.com/rss/articles/...)
// to their real destination publisher URLs so articles and images can be scraped cleanly.
// Supports both legacy base64-encoded protobuf tokens and modern AU_yqL tokens via
// Google News's DotsSplashUi batchexecute (Fbv4je) endpoint.

import {
    createAbortError,
    createLinkedController,
    getBrowserHeaders,
    isAbortError,
} from './scraperHttp';

export interface ResolveGoogleNewsOptions {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}

const GOOGLE_NEWS_ARTICLE_PATH_REGEX = /^\/(?:rss\/)?(?:articles|read)\/([^/?#]+)/i;

interface ResolverCacheEntry {
    value: string | null;
    expiresAt: number;
}

const resolvedUrlCache = new Map<string, ResolverCacheEntry>();
const inFlightResolutions = new Map<string, Promise<string | null>>();
const MAX_RESOLVER_CACHE_SIZE = 500;
const POSITIVE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000;

export const resetGoogleNewsResolverCache = (): void => {
    resolvedUrlCache.clear();
    inFlightResolutions.clear();
};

export const isGoogleNewsArticleUrl = (rawUrl: string | null | undefined): boolean => {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    try {
        const parsed = new URL(trimmed);
        return (
            parsed.hostname.toLowerCase() === 'news.google.com' &&
            GOOGLE_NEWS_ARTICLE_PATH_REGEX.test(parsed.pathname)
        );
    } catch {
        return false;
    }
};

export const extractGoogleNewsArticleId = (rawUrl: string | null | undefined): string | null => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.hostname.toLowerCase() !== 'news.google.com') return null;
        const match = parsed.pathname.match(GOOGLE_NEWS_ARTICLE_PATH_REGEX);
        return match?.[1] ? decodeURIComponent(match[1]) : null;
    } catch {
        return null;
    }
};

const isValidResolvedPublisherUrl = (candidate: string | null | undefined): candidate is string => {
    if (!candidate || typeof candidate !== 'string') return false;
    try {
        const parsed = new URL(candidate.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        if (host === 'news.google.com' || host.endsWith('.news.google.com')) return false;
        return Boolean(host);
    } catch {
        return false;
    }
};

const decodeBase64UrlToBytes = (token: string): Uint8Array | null => {
    try {
        const base64 = token.replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
        if (typeof atob === 'function') {
            const binary = atob(padded);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return bytes;
        }
        return null;
    } catch {
        return null;
    }
};

/**
 * Fast offline decoder for legacy Google News base64 protobuf article IDs.
 * Returns null for modern encrypted `AU_yqL...` tokens (which require batchexecute).
 */
export const decodeLegacyGoogleNewsToken = (articleId: string | null | undefined): string | null => {
    if (!articleId || typeof articleId !== 'string') return null;
    const bytes = decodeBase64UrlToBytes(articleId);
    if (!bytes || bytes.length < 8) return null;

    // Decode as Latin-1 / UTF-8 to inspect for modern AU_yqL prefix or embedded http(s) URL
    let text = '';
    try {
        text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
        return null;
    }

    if (text.includes('AU_yqL')) {
        return null;
    }

    // Legacy protobuf payload embeds the publisher URL directly as a length-delimited UTF-8 string
    const match = text.match(/https?:\/\/[^\s\u0000-\u001f\u007f-\u009f"<>\\]+/);
    const candidate = match?.[0]?.trim() || null;
    return isValidResolvedPublisherUrl(candidate) ? candidate : null;
};

const getDirectFetchImpl = async (customFetch?: typeof fetch): Promise<typeof fetch | null> => {
    if (customFetch) return customFetch;

    if (
        typeof window !== 'undefined' &&
        (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    ) {
        try {
            const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
            return tauriFetch as unknown as typeof fetch;
        } catch {
            // Fall through to standard fetch
        }
    }

    if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
        return window.fetch.bind(window);
    }
    if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
        return globalThis.fetch.bind(globalThis);
    }
    return null;
};

const cacheResolvedUrl = (key: string, value: string | null, now = Date.now()): void => {
    if (resolvedUrlCache.size >= MAX_RESOLVER_CACHE_SIZE) {
        const oldestKey = resolvedUrlCache.keys().next().value;
        if (oldestKey !== undefined) {
            resolvedUrlCache.delete(oldestKey);
        }
    }
    const ttl = value ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
    resolvedUrlCache.set(key, { value, expiresAt: now + ttl });
};

const unescapeRpcUrl = (raw: string): string =>
    raw
        .replace(/\\+u003d/gi, '=')
        .replace(/\\+u0026/gi, '&')
        .replace(/\\+u003f/gi, '?')
        .replace(/\\+u003a/gi, ':')
        .replace(/\\+u002f/gi, '/')
        .replace(/\\+\//g, '/');

/**
 * Extracts the decoded publisher URL from Google News's DotsSplashUi batchexecute response.
 */
export const parseBatchExecuteDecodedUrl = (rpcText: string | null | undefined): string | null => {
    if (!rpcText || typeof rpcText !== 'string') return null;
    // Response contains escaped JSON string: [\"garturlres\",\"https://example.com/...\",1]
    const escapedMatch = rpcText.match(/\\"garturlres\\",\\"(https?:.*?)\\"/);
    if (escapedMatch?.[1]) {
        const unescaped = unescapeRpcUrl(escapedMatch[1]);
        if (isValidResolvedPublisherUrl(unescaped)) {
            return unescaped;
        }
    }
    const plainMatch = rpcText.match(/"garturlres"\s*,\s*"(https?:.*?)"/);
    if (plainMatch?.[1]) {
        const unescaped = unescapeRpcUrl(plainMatch[1]);
        if (isValidResolvedPublisherUrl(unescaped)) {
            return unescaped;
        }
    }
    return null;
};

/**
 * Resolves a Google News article URL (`https://news.google.com/rss/articles/...`)
 * to its actual destination publisher URL, or returns `null` if it cannot be resolved.
 */
export const resolveGoogleNewsUrl = async (
    rawUrl: string | null | undefined,
    options: ResolveGoogleNewsOptions = {}
): Promise<string | null> => {
    if (!isGoogleNewsArticleUrl(rawUrl)) return null;
    const { signal, fetchImpl, timeoutMs = 6500 } = options;
    if (signal?.aborted) throw createAbortError();

    const articleId = extractGoogleNewsArticleId(rawUrl);
    if (!articleId) return null;

    if (!fetchImpl) {
        const cached = resolvedUrlCache.get(articleId);
        if (cached) {
            if (cached.expiresAt > Date.now()) {
                return cached.value;
            }
            resolvedUrlCache.delete(articleId);
        }
    }

    // 1. Fast offline path for legacy base64 protobuf tokens
    const legacyUrl = decodeLegacyGoogleNewsToken(articleId);
    if (legacyUrl) {
        if (!fetchImpl) cacheResolvedUrl(articleId, legacyUrl);
        return legacyUrl;
    }

    if (!fetchImpl && inFlightResolutions.has(articleId)) {
        return inFlightResolutions.get(articleId)!;
    }

    // 2. Modern AU_yqL tokens: fetch signature + timestamp, then call batchexecute Fbv4je
    const work = (async (): Promise<string | null> => {
        const fetchFn = await getDirectFetchImpl(fetchImpl);
        if (!fetchFn) {
            if (!fetchImpl) cacheResolvedUrl(articleId, null);
            return null;
        }

        const { controller, cleanup } = createLinkedController(signal, timeoutMs);
        try {
            const articlePageUrl = `https://news.google.com/articles/${encodeURIComponent(articleId)}`;
            const pageRes = await fetchFn(articlePageUrl, {
                method: 'GET',
                headers: getBrowserHeaders('text/html,application/xhtml+xml,*/*;q=0.8', 0),
                signal: controller.signal,
            });

            if (!pageRes || !pageRes.ok) {
                if (!fetchImpl) cacheResolvedUrl(articleId, null);
                return null;
            }

            const pageHtml = await pageRes.text();
            if (signal?.aborted) throw createAbortError();

            const sigMatch = pageHtml.match(/data-n-a-sg=["']([^"']+)["']/);
            const tsMatch = pageHtml.match(/data-n-a-ts=["']([^"']+)["']/);
            const signature = sigMatch?.[1];
            const timestamp = tsMatch?.[1] ? Number(tsMatch[1]) : NaN;

            if (!signature || !Number.isFinite(timestamp)) {
                if (!fetchImpl) cacheResolvedUrl(articleId, null);
                return null;
            }

            const rpcPayload = [
                'garturlreq',
                [
                    ['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1],
                    'X',
                    'X',
                    1,
                    [1, 1, 1],
                    1,
                    1,
                    null,
                    0,
                    0,
                    null,
                    0,
                ],
                articleId,
                timestamp,
                signature,
            ];

            const formBody =
                'f.req=' +
                encodeURIComponent(JSON.stringify([[['Fbv4je', JSON.stringify(rpcPayload), null, 'generic']]]));

            const rpcRes = await fetchFn('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                    'User-Agent': getBrowserHeaders()['User-Agent'],
                },
                body: formBody,
                signal: controller.signal,
            });

            if (!rpcRes || !rpcRes.ok) {
                if (!fetchImpl) cacheResolvedUrl(articleId, null);
                return null;
            }

            const rpcText = await rpcRes.text();
            if (signal?.aborted) throw createAbortError();

            const decodedUrl = parseBatchExecuteDecodedUrl(rpcText);
            if (!fetchImpl) cacheResolvedUrl(articleId, decodedUrl);
            return decodedUrl;
        } catch (err) {
            if (isAbortError(err) || signal?.aborted) {
                throw createAbortError();
            }
            if (!fetchImpl) cacheResolvedUrl(articleId, null);
            return null;
        } finally {
            cleanup();
            if (!fetchImpl) {
                inFlightResolutions.delete(articleId);
            }
        }
    })();

    if (!fetchImpl) {
        inFlightResolutions.set(articleId, work);
    }
    return work;
};
