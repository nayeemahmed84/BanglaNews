import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
    scrapeImage,
    setImageCacheEntry,
    getImageCacheEntry,
    getImageCacheSize,
    clearImageCache,
    resetImageMemoryCache,
    NEGATIVE_TTL_MS,
    POSITIVE_TTL_MS,
} from './imageScraper.js';
import { configureDatabase, closeDatabase, resetDatabaseForTests } from './database/index.js';
import { upsertArticles, countCachedArticles } from './database/repositories/articlesRepository.js';
import { addBookmark, getBookmarks } from './database/repositories/bookmarksRepository.js';

describe('Bounded, per-entry expiring SQLite image cache (Action 5)', () => {
    let fakeIdb: IDBFactory;
    const dbName = 'BanglaNews_Test_ImageCache';

    const configureForDb = () => {
        configureDatabase({
            forceBackend: 'sql.js',
            sqlJsOptions: {
                idbName: dbName,
                indexedDBFactory: fakeIdb,
            },
        });
    };

    beforeEach(async () => {
        resetImageMemoryCache();
        await resetDatabaseForTests();
        fakeIdb = new IDBFactory();
        configureForDb();
    });

    afterEach(async () => {
        resetImageMemoryCache();
        await resetDatabaseForTests();
    });

    it('expires negative results independently of newer writes and retries after negative TTL', async () => {
        const t0 = 1_700_000_000_000;
        const fetcher = vi.fn()
            .mockResolvedValueOnce('<html><body>No image here</body></html>')
            .mockResolvedValueOnce('<html><head><meta property="og:image" content="https://cdn.example.com/found.jpg" /></head></html>');

        // 1. First lookup fails -> cached as negative entry
        const first = await scrapeImage('https://news.example/a1', { now: t0, fetcher });
        expect(first).toBeNull();
        expect(fetcher).toHaveBeenCalledTimes(1);

        // 2. A newer successful write for another URL must NOT extend a1's negative TTL
        await setImageCacheEntry('https://news.example/other', 'https://cdn.example.com/other.jpg', {
            now: t0 + NEGATIVE_TTL_MS - 1000
        });

        // Still cached just before expiry
        const beforeExpiry = await scrapeImage('https://news.example/a1', {
            now: t0 + NEGATIVE_TTL_MS - 500,
            fetcher
        });
        expect(beforeExpiry).toBeNull();
        expect(fetcher).toHaveBeenCalledTimes(1);

        // After negative TTL expires, a1 is retried and succeeds
        const afterExpiry = await scrapeImage('https://news.example/a1', {
            now: t0 + NEGATIVE_TTL_MS + 1000,
            fetcher
        });
        expect(afterExpiry).toBe('https://cdn.example.com/found.jpg');
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('evicts oldest least-recently-used entries first while retaining recently accessed entries', async () => {
        const t0 = 1_700_000_000_000;
        await setImageCacheEntry('https://news.example/1', 'https://cdn.example.com/1.jpg', { now: t0, maxEntries: 2 });
        await setImageCacheEntry('https://news.example/2', 'https://cdn.example.com/2.jpg', { now: t0 + 100, maxEntries: 2 });

        // Access entry 1 so its last_accessed becomes newer than entry 2
        expect((await getImageCacheEntry('https://news.example/1', t0 + 200)).value).toBe('https://cdn.example.com/1.jpg');

        // Adding entry 3 should evict entry 2 (oldest last_accessed)
        await setImageCacheEntry('https://news.example/3', 'https://cdn.example.com/3.jpg', { now: t0 + 300, maxEntries: 2 });

        expect(await getImageCacheSize()).toBe(2);
        expect((await getImageCacheEntry('https://news.example/2', t0 + 301)).hit).toBe(false);
        expect((await getImageCacheEntry('https://news.example/1', t0 + 301)).hit).toBe(true);
        expect((await getImageCacheEntry('https://news.example/3', t0 + 301)).hit).toBe(true);
    });

    it('evicts oldest entries when byte capacity cap is exceeded', async () => {
        const t0 = 1_700_000_000_000;
        const longUrl = 'https://cdn.example.com/' + 'x'.repeat(120) + '.jpg';
        await setImageCacheEntry('https://news.example/b1', longUrl, { now: t0, maxBytes: 300 });
        await setImageCacheEntry('https://news.example/b2', longUrl, { now: t0 + 100, maxBytes: 300 });

        expect(await getImageCacheSize()).toBe(1);
        expect((await getImageCacheEntry('https://news.example/b1', t0 + 101)).hit).toBe(false);
        expect((await getImageCacheEntry('https://news.example/b2', t0 + 101)).hit).toBe(true);
    });

    it('expires positive entries after POSITIVE_TTL_MS and persists across adapter reload', async () => {
        const t0 = 1_700_000_000_000;
        await setImageCacheEntry('https://news.example/p1', 'https://cdn.example.com/p1.jpg', { now: t0 });

        // Close adapter and wipe in-memory cache to simulate full app reload
        await closeDatabase();
        resetImageMemoryCache();
        configureForDb();

        expect((await getImageCacheEntry('https://news.example/p1', t0 + POSITIVE_TTL_MS - 1000)).value)
            .toBe('https://cdn.example.com/p1.jpg');
        expect((await getImageCacheEntry('https://news.example/p1', t0 + POSITIVE_TTL_MS + 1000)).hit).toBe(false);
    });

    it('clearImageCache clears only image_cache and preserves feed rows and bookmarks', async () => {
        await setImageCacheEntry('https://news.example/c1', 'https://cdn.example.com/c1.jpg');
        await upsertArticles([{ id: 'art-1', title: 'Keep me' }], { pruneStale: false });
        await addBookmark('art-1');

        await clearImageCache();

        expect(await getImageCacheSize()).toBe(0);
        expect(await countCachedArticles()).toBe(1);
        expect(await getBookmarks()).toEqual(['art-1']);
    });
});
