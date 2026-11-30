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
    fetchResilientText,
    isValidHtmlPayload,
    resolveUrl,
    extractBestImgSrc,
    isLikelyJunkImageUrl,
    pickBestSrcsetUrl,
} from './scraperHttp.js';

export const CACHE_KEY = 'bangla_news_image_cache';
export { POSITIVE_TTL_MS, NEGATIVE_TTL_MS, MAX_CACHE_ENTRIES, MAX_CACHE_BYTES };

// Optional short-lived in-memory read-through map (never outlives SQLite expiry)
const imageMemoryCache = new Map();
const pendingBatchEntries = new Map();

export const resetImageMemoryCache = () => {
    imageMemoryCache.clear();
    pendingBatchEntries.clear();
};

export const setImageCacheEntry = async (
    url,
    value,
    {
        now = Date.now(),
        persist = true,
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
    } = {}
) => {
    if (!url) return;
    const ttl = value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    const entry = {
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
} = {}) => {
    const entries = Array.from(pendingBatchEntries.entries());
    if (entries.length === 0) return true;
    await upsertImageCacheBatch(entries, { now, maxEntries, maxBytes });
    pendingBatchEntries.clear();
    return true;
};

export const getImageCacheEntry = async (url, now = Date.now()) => {
    if (!url) return { hit: false, value: null };

    const mem = imageMemoryCache.get(url);
    if (mem) {
        if (mem.expiresAt <= now) {
            imageMemoryCache.delete(url);
        } else {
            // Confirm against SQLite and update last_accessed
            const dbHit = await getImageCacheEntryFromDb(url, { now });
            if (dbHit.hit) {
                mem.lastAccessed = now;
                return { hit: true, value: dbHit.value };
            }
            imageMemoryCache.delete(url);
            return { hit: false, value: null };
        }
    }

    const dbRes = await getImageCacheEntryFromDb(url, { now });
    if (dbRes.hit) {
        imageMemoryCache.set(url, {
            value: dbRes.value,
            expiresAt: dbRes.expiresAt,
            lastAccessed: dbRes.lastAccessed,
        });
        return { hit: true, value: dbRes.value };
    }

    return { hit: false, value: null };
};

export const getImageCacheSize = async () => countImageCacheEntries();

const fetchWithProxy = async (url) =>
    fetchResilientText(url, {
        timeoutMs: 6500,
        proxyTimeoutMs: 5500,
        validate: isValidHtmlPayload,
        retries: 1,
    });

const extractJsonLdImage = (doc, baseUrl) => {
    const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
        try {
            const parsed = JSON.parse(script.textContent || '');
            const stack = [parsed];
            while (stack.length > 0) {
                const node = stack.pop();
                if (!node || typeof node !== 'object') continue;
                if (Array.isArray(node)) {
                    node.forEach((child) => stack.push(child));
                    continue;
                }
                if (Array.isArray(node['@graph'])) {
                    stack.push(node['@graph']);
                }
                if (node.image) {
                    const raw = typeof node.image === 'string'
                        ? node.image
                        : Array.isArray(node.image)
                            ? (typeof node.image[0] === 'string' ? node.image[0] : node.image[0]?.url)
                            : node.image?.url;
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
export const extractImageFromHtml = (html, baseUrl = null) => {
    if (!html) return null;
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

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
        const resolved = resolveUrl(raw, baseUrl);
        if (resolved && !isLikelyJunkImageUrl(resolved)) {
            return resolved;
        }
    }

    // 2. JSON-LD image
    const jsonLdImg = extractJsonLdImage(doc, baseUrl);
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

    for (const selector of domSelectors) {
        const el = doc.querySelector(selector);
        const src = extractBestImgSrc(el, baseUrl);
        if (src) return src;
    }

    // 4. <picture><source srcset> fallback
    const pictureSource = doc.querySelector('picture source[srcset], picture source[data-srcset]');
    if (pictureSource) {
        const best = pickBestSrcsetUrl(
            pictureSource.getAttribute('data-srcset') || pictureSource.getAttribute('srcset'),
            baseUrl
        );
        if (best && !isLikelyJunkImageUrl(best)) {
            return best;
        }
    }

    return null;
};

export const scrapeImage = async (url, options = {}) => {
    const {
        now = Date.now(),
        deferPersist = false,
        fetcher = fetchWithProxy,
        maxEntries = MAX_CACHE_ENTRIES,
        maxBytes = MAX_CACHE_BYTES,
    } = options;

    // Check per-entry SQLite cache first (respecting independent positive/negative expiry)
    const cached = await getImageCacheEntry(url, now);
    if (cached.hit) {
        return cached.value;
    }

    try {
        const html = await fetcher(url);
        const image = html ? extractImageFromHtml(html, url) : null;

        await setImageCacheEntry(url, image, {
            now,
            persist: !deferPersist,
            maxEntries,
            maxBytes,
        });
        return image;
    } catch (error) {
        console.warn('Image scrape failed:', error?.message || error);
        await setImageCacheEntry(url, null, {
            now,
            persist: !deferPersist,
            maxEntries,
            maxBytes,
        });
        return null;
    }
};

// Get cached image without fetching
export const getCachedImage = async (url, now = Date.now()) => {
    const cached = await getImageCacheEntry(url, now);
    return cached.hit ? cached.value : null;
};

// Batch scrape images for multiple articles with batched SQLite cache persistence
export const scrapeImagesForArticles = async (articles, onImageFound) => {
    const now = Date.now();
    let cachedCount = 0;
    const articlesNeedingImages = [];

    for (const article of articles) {
        if (!article.image && article.link) {
            let cached;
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

    let dirtyCount = 0;
    try {
        for (const article of articlesNeedingImages) {
            try {
                const image = await scrapeImage(article.link, { deferPersist: true });
                dirtyCount++;
                if (image) {
                    article.image = image;
                    onImageFound(article.id, image);
                    console.log(`✓ Found image for: ${article.title.substring(0, 30)}...`);
                }
                if (dirtyCount >= 5) {
                    await persistImageCache();
                    dirtyCount = 0;
                }
                await new Promise(resolve => setTimeout(resolve, 300));
            } catch {
                // Continue with next article
            }
        }
    } finally {
        if (dirtyCount > 0) {
            try {
                await persistImageCache();
            } catch (err) {
                console.warn('Failed to flush image cache batch:', err);
            }
        }
    }

    console.log('🖼️ Image scraping complete');
};

// Clear image cache in SQLite and memory (never touches feed rows, preferences, history, bookmarks, or offline articles)
export const clearImageCache = async () => {
    imageMemoryCache.clear();
    pendingBatchEntries.clear();
    await clearImageCacheInDb();
    console.log('🗑️ Image cache cleared');
};
