// Image scraper service backed by bounded, per-entry expiring LRU SQLite cache

import {
    POSITIVE_TTL_MS,
    NEGATIVE_TTL_MS,
    MAX_CACHE_ENTRIES,
    MAX_CACHE_BYTES,
    getImageCacheEntryFromDb,
    setImageCacheEntryInDb,
    upsertImageCacheBatch,
    clearImageCacheInDb,
    countImageCacheEntries,
} from './database/repositories/imageCacheRepository.js';
import {
    fetchResilientTextWithMeta,
    isValidHtmlPayload,
    resolveUrl,
    resolveDocumentBaseUrl,
    extractBestImgSrc,
    isLikelyJunkImageUrl,
    pickBestSrcsetUrl,
} from './scraperHttp.js';
import { isGoogleNewsArticleUrl } from './googleNewsResolver.js';
import type { NewsArticle } from '../types';

export const CACHE_KEY = 'bangla_news_image_cache';
export { POSITIVE_TTL_MS, NEGATIVE_TTL_MS, MAX_CACHE_ENTRIES, MAX_CACHE_BYTES };

export interface ImageCacheMemoryEntry {
    value: string | null;
    expiresAt: number;
    lastAccessed: number;
}

export interface SetImageCacheOptions {
    now?: number;
    persist?: boolean;
    maxEntries?: number;
    maxBytes?: number;
}

export interface PersistImageCacheOptions {
    now?: number;
    maxEntries?: number;
    maxBytes?: number;
}

export interface ImageCacheLookupResult {
    hit: boolean;
    value: string | null;
}

export interface ScrapeImageOptions {
    now?: number;
    deferPersist?: boolean;
    fetcher?: (url: string) => Promise<string | null>;
    maxEntries?: number;
    maxBytes?: number;
}

// Optional short-lived in-memory read-through map (never outlives SQLite expiry)
const imageMemoryCache = new Map<string, ImageCacheMemoryEntry>();
const pendingBatchEntries = new Map<string, ImageCacheMemoryEntry>();
const inFlightImageScrapes = new Map<string, Promise<string | null>>();

export const resetImageMemoryCache = (): void => {
    imageMemoryCache.clear();
    pendingBatchEntries.clear();
    inFlightImageScrapes.clear();
};

export const pruneImageMemoryCache = (now = Date.now()): number => {
    let removed = 0;
    for (const [url, entry] of imageMemoryCache.entries()) {
        if (entry.expiresAt <= now) {
            imageMemoryCache.delete(url);
            removed++;
        }
    }
    for (const [url, entry] of pendingBatchEntries.entries()) {
        if (entry.expiresAt <= now) {
            pendingBatchEntries.delete(url);
        }
    }
    return removed;
};

export const setImageCacheEntry = async (
    url: string | null | undefined,
    value: string | null | undefined,
    {
        now = Date.now(),
        persist = true,
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
    }: SetImageCacheOptions = {}
): Promise<void> => {
    if (!url) return;
    const ttl = value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    const entry: ImageCacheMemoryEntry = {
        value: value || null,
        expiresAt: now + ttl,
        lastAccessed: now,
    };

    imageMemoryCache.set(url, entry);

    if (persist) {
        await setImageCacheEntryInDb(url, value || null, { now, maxEntries, maxBytes });
        pendingBatchEntries.delete(url);
    } else {
        pendingBatchEntries.set(url, entry);
    }
};

export const persistImageCache = async ({
    now = Date.now(),
    maxEntries = MAX_CACHE_ENTRIES,
    maxBytes = MAX_CACHE_BYTES,
}: PersistImageCacheOptions = {}): Promise<boolean> => {
    const entries = Array.from(pendingBatchEntries.entries());
    if (entries.length === 0) return true;
    await upsertImageCacheBatch(entries, { now, maxEntries, maxBytes });
    pendingBatchEntries.clear();
    return true;
};

export const getImageCacheEntry = async (
    url: string | null | undefined,
    now = Date.now()
): Promise<ImageCacheLookupResult> => {
    if (!url) return { hit: false, value: null };

    const mem = imageMemoryCache.get(url);
    if (mem) {
        if (mem.expiresAt <= now) {
            imageMemoryCache.delete(url);
        } else {
            // Confirm against SQLite and update last_accessed
            const dbHit = await getImageCacheEntryFromDb(url, { now });
            if (dbHit.hit) {
                if (dbHit.value && isLikelyJunkImageUrl(dbHit.value)) {
                    imageMemoryCache.delete(url);
                    return { hit: false, value: null };
                }
                mem.lastAccessed = now;
                return { hit: true, value: dbHit.value };
            }
            imageMemoryCache.delete(url);
            return { hit: false, value: null };
        }
    }

    const dbRes = await getImageCacheEntryFromDb(url, { now });
    if (dbRes.hit) {
        if (dbRes.value && isLikelyJunkImageUrl(dbRes.value)) {
            return { hit: false, value: null };
        }
        imageMemoryCache.set(url, {
            value: dbRes.value,
            expiresAt: dbRes.expiresAt ?? now + (dbRes.value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
            lastAccessed: dbRes.lastAccessed ?? now,
        });
        return { hit: true, value: dbRes.value };
    }

    return { hit: false, value: null };
};

export const getImageCacheSize = async (): Promise<number> => countImageCacheEntries();

const fetchWithProxyMeta = async (url: string): Promise<{ text: string | null; finalUrl: string | null }> => {
    const res = await fetchResilientTextWithMeta(url, {
        timeoutMs: 6500,
        proxyTimeoutMs: 5500,
        validate: isValidHtmlPayload,
        retries: 1,
    });
    return { text: res.text, finalUrl: res.finalUrl ?? null };
};

const extractJsonLdImage = (doc: Document, baseUrl: string | null): string | null => {
    const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
        try {
            const parsed: unknown = JSON.parse(script.textContent || '');
            const stack: unknown[] = [parsed];
            while (stack.length > 0) {
                const node = stack.pop();
                if (!node || typeof node !== 'object') continue;
                if (Array.isArray(node)) {
                    node.forEach((child) => stack.push(child));
                    continue;
                }
                const obj = node as Record<string, unknown>;
                if (Array.isArray(obj['@graph'])) {
                    stack.push(obj['@graph']);
                }
                if (obj.image) {
                    const imgField = obj.image;
                    const raw = typeof imgField === 'string'
                        ? imgField
                        : Array.isArray(imgField)
                            ? (typeof imgField[0] === 'string'
                                ? imgField[0]
                                : (imgField[0] as { url?: string } | undefined)?.url)
                            : (imgField as { url?: string } | null)?.url;
                    const resolved = resolveUrl(raw, baseUrl);
                    if (resolved && !isLikelyJunkImageUrl(resolved)) {
                        return resolved;
                    }
                }
            }
        } catch {
            // ignore malformed JSON-LD
        }
    }
    return null;
};

// Extract main image from article HTML with relative URL resolution & lazy-image support
export const extractImageFromHtml = (html: string | null | undefined, baseUrl: string | null = null): string | null => {
    if (!html) return null;
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const effectiveBaseUrl = resolveDocumentBaseUrl(doc, baseUrl) || baseUrl;

    // 1. Meta & link tags
    const metaSelectors = [
        'meta[property="og:image:secure_url"]',
        'meta[property="og:image"]',
        'meta[name="og:image"]',
        'meta[name="twitter:image:src"]',
        'meta[name="twitter:image"]',
        'meta[property="twitter:image"]',
        'link[rel="image_src"]',
        'meta[itemprop="image"]',
    ];

    for (const selector of metaSelectors) {
        const el = doc.querySelector(selector);
        const raw = el?.getAttribute('content') || el?.getAttribute('href');
        const resolved = resolveUrl(raw, effectiveBaseUrl);
        if (resolved && !isLikelyJunkImageUrl(resolved)) {
            return resolved;
        }
    }

    // 2. JSON-LD image
    const jsonLdImg = extractJsonLdImage(doc, effectiveBaseUrl);
    if (jsonLdImg) return jsonLdImg;

    // 3. Common featured & article image selectors (with lazy-load & srcset support)
    const domSelectors = [
        '.featured-image img',
        '.featured_image img',
        '.post-thumbnail img',
        '.article-image img',
        '.article_image img',
        '.news-image img',
        '.news_image img',
        '.entry-thumb img',
        '.jeg_featured_img img',
        'article figure img',
        'article img',
        '.article-content img',
        '.news-content img',
        '.story-content img',
        'main img',
        '.content img',
        'figure img',
    ];

    const isTinyDimension = (imgEl: Element): boolean => {
        const w = parseInt(imgEl.getAttribute('width') || '', 10);
        const h = parseInt(imgEl.getAttribute('height') || '', 10);
        return (Number.isFinite(w) && w > 0 && w <= 80) || (Number.isFinite(h) && h > 0 && h <= 80);
    };

    for (const selector of domSelectors) {
        const els = doc.querySelectorAll(selector);
        for (const el of els) {
            if (isTinyDimension(el)) continue;
            const src = extractBestImgSrc(el, effectiveBaseUrl);
            if (src) return src;
        }
    }

    // 4. <picture><source srcset> fallback
    const pictureSource = doc.querySelector('picture source[srcset], picture source[data-srcset]');
    if (pictureSource) {
        const best = pickBestSrcsetUrl(
            pictureSource.getAttribute('data-srcset') || pictureSource.getAttribute('srcset'),
            effectiveBaseUrl
        );
        if (best && !isLikelyJunkImageUrl(best)) {
            return best;
        }
    }

    return null;
};

export const scrapeImage = async (url: string, options: ScrapeImageOptions = {}): Promise<string | null> => {
    if (!url || isGoogleNewsArticleUrl(url)) {
        return null;
    }
    const {
        now = Date.now(),
        deferPersist = false,
        fetcher,
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
    } = options;

    // Check per-entry SQLite cache first (respecting independent positive/negative expiry)
    const cached = await getImageCacheEntry(url, now);
    if (cached.hit) {
        return cached.value;
    }

    if (!fetcher && inFlightImageScrapes.has(url)) {
        return inFlightImageScrapes.get(url)!;
    }

    const work = (async (): Promise<string | null> => {
        try {
            let html: string | null = null;
            let baseUrl = url;
            if (fetcher) {
                html = await fetcher(url);
            } else {
                const res = await fetchWithProxyMeta(url);
                html = res.text;
                if (res.finalUrl) baseUrl = res.finalUrl;
            }
            const image = html ? extractImageFromHtml(html, baseUrl) : null;

            await setImageCacheEntry(url, image, {
                now,
                persist: !deferPersist,
                maxEntries,
                maxBytes,
            });
            return image;
        } catch (error) {
            console.warn('Image scrape failed:', error instanceof Error ? error.message : error);
            await setImageCacheEntry(url, null, {
                now,
                persist: !deferPersist,
                maxEntries,
                maxBytes,
            });
            return null;
        } finally {
            if (!fetcher) {
                inFlightImageScrapes.delete(url);
            }
        }
    })();

    if (!fetcher) {
        inFlightImageScrapes.set(url, work);
    }
    return work;
};

// Get cached image without fetching
export const getCachedImage = async (url: string | null | undefined, now = Date.now()): Promise<string | null> => {
    const cached = await getImageCacheEntry(url, now);
    return cached.hit ? cached.value : null;
};

// Batch scrape images for multiple articles with batched SQLite cache persistence
export const scrapeImagesForArticles = async (
    articles: NewsArticle[],
    onImageFound: (articleId: string, imageUrl: string) => void
): Promise<void> => {
    const now = Date.now();
    let cachedCount = 0;
    const articlesNeedingImages: NewsArticle[] = [];

    for (const article of articles) {
        if (!article.image && article.link && !isGoogleNewsArticleUrl(article.link)) {
            let cached: ImageCacheLookupResult;
            try {
                cached = await getImageCacheEntry(article.link, now);
            } catch (err) {
                console.warn('Image cache lookup failed:', err);
                cached = { hit: false, value: null };
            }
            if (cached.hit) {
                if (cached.value) {
                    article.image = cached.value;
                    onImageFound(article.id, cached.value);
                    cachedCount++;
                }
            } else {
                articlesNeedingImages.push(article);
            }
        }
    }

    if (cachedCount > 0) {
        console.log(`📦 Applied ${cachedCount} cached images`);
    }

    if (articlesNeedingImages.length === 0) {
        console.log('🖼️ All images loaded from cache');
        return;
    }

    console.log(`🖼️ Scraping images for ${articlesNeedingImages.length} articles...`);

    const IMAGE_SCRAPE_CONCURRENCY = 3;
    let nextIndex = 0;
    let dirtyCount = 0;
    let flushing: Promise<void> | null = null;

    const flushBatchIfNeeded = async (force = false): Promise<void> => {
        if (!force && dirtyCount < 5) return;
        if (flushing) {
            await flushing;
            if (!force && dirtyCount < 5) return;
        }
        if (dirtyCount === 0) return;
        dirtyCount = 0;
        flushing = persistImageCache()
            .then(() => undefined)
            .catch((err) => {
                console.warn('Failed to flush image cache batch:', err);
            })
            .finally(() => {
                flushing = null;
            });
        await flushing;
    };

    const worker = async (): Promise<void> => {
        while (nextIndex < articlesNeedingImages.length) {
            const current = nextIndex++;
            const article = articlesNeedingImages[current];
            try {
                const image = await scrapeImage(article.link, { deferPersist: true });
                dirtyCount++;
                if (image) {
                    article.image = image;
                    onImageFound(article.id, image);
                    console.log(`✓ Found image for: ${article.title.substring(0, 30)}...`);
                }
                if (dirtyCount >= 5) {
                    await flushBatchIfNeeded(false);
                }
                await new Promise((resolve) => setTimeout(resolve, 120));
            } catch {
                // Continue with next article
            }
        }
    };

    try {
        const workerCount = Math.min(IMAGE_SCRAPE_CONCURRENCY, articlesNeedingImages.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
        await flushBatchIfNeeded(true);
    }

    console.log('🖼️ Image scraping complete');
};

// Clear image cache in SQLite and memory (never touches feed rows, preferences, history, bookmarks, or offline articles)
export const clearImageCache = async (): Promise<void> => {
    imageMemoryCache.clear();
    pendingBatchEntries.clear();
    await clearImageCacheInDb();
    console.log('🗑️ Image cache cleared');
};
