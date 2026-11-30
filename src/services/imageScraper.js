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

const CORS_PROXIES = [
    'https://corsproxy.io/?',
    'https://api.codetabs.com/v1/proxy?quest=',
    'https://thingproxy.freeboard.io/fetch/'
];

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

const fetchWithProxy = async (url) => {
    // In Tauri desktop, fetch directly with native HTTP first (faster & no CORS proxy limits)
    if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__) {
        let timeoutId = null;
        try {
            const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
            const controller = new AbortController();
            timeoutId = setTimeout(() => controller.abort(), 6000);
            const response = await tauriFetch(url, {
                method: 'GET',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                },
                signal: controller.signal,
            });
            if (response.ok) {
                return await response.text();
            }
        } catch {
            // fall through to proxy race
        } finally {
            if (timeoutId !== null) clearTimeout(timeoutId);
        }
    }

    try {
        return await Promise.any(
            CORS_PROXIES.map(async (proxy) => {
                let timeoutId = null;
                try {
                    const controller = new AbortController();
                    timeoutId = setTimeout(() => controller.abort(), 5000);
                    const response = await fetch(proxy + encodeURIComponent(url), {
                        signal: controller.signal
                    });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    return await response.text();
                } finally {
                    if (timeoutId !== null) clearTimeout(timeoutId);
                }
            })
        );
    } catch {
        return null;
    }
};

// Extract main image from article HTML
const extractImageFromHtml = (html) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const imageSelectors = [
        'meta[property="og:image"]',
        'meta[name="og:image"]',
        'meta[name="twitter:image"]',
        'meta[property="twitter:image"]',
        'meta[itemprop="image"]',
        '.featured-image img',
        '.post-thumbnail img',
        '.article-image img',
        '.news-image img',
        '.entry-thumb img',
        'article img',
        '.article-content img',
        '.news-content img',
        '.story-content img',
        'main img',
        '.content img'
    ];

    for (const selector of imageSelectors) {
        const el = doc.querySelector(selector);
        if (el) {
            let imageUrl = el.getAttribute('content') || el.getAttribute('src') || el.getAttribute('data-src');

            if (imageUrl) {
                if (imageUrl.startsWith('//')) {
                    imageUrl = 'https:' + imageUrl;
                }

                if (!imageUrl.includes('logo') &&
                    !imageUrl.includes('icon') &&
                    !imageUrl.includes('avatar') &&
                    !imageUrl.includes('placeholder') &&
                    !imageUrl.includes('1x1') &&
                    !imageUrl.includes('blank')) {
                    return imageUrl;
                }
            }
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
        const image = html ? extractImageFromHtml(html) : null;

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
