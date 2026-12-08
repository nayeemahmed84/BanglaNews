import { describe, it, expect, vi } from 'vitest';
import {
    fetchNewsWithStatus,
    SOURCE_CONCURRENCY_LIMIT,
    discoverSource,
    testSource,
    generateSourceId,
    findDuplicateSource,
    normalizeSourceUrl,
    parseFeedXml,
    parseHomepageHtml,
    cleanExtractedHeadline,
    DEFAULT_SOURCES,
    POPULAR_BANGLA_SOURCES
} from './newsService';
import type { NewsArticle, NewsSource } from '../types';

const makeSources = (count: number): NewsSource[] =>
    Array.from({ length: count }, (_, idx) => ({
        id: `src-${idx + 1}`,
        name: `Source ${idx + 1}`,
        url: `https://example.com/rss-${idx + 1}.xml`,
        homepage: `https://example.com/${idx + 1}`,
        color: '#000000'
    }));

describe('fetchNewsWithStatus bounded concurrency & cancellation', () => {
    it('never exceeds the configured concurrency limit and reports completion-order progress', async () => {
        const sources = makeSources(6);
        let active = 0;
        let peakActive = 0;
        const completionOrder: string[] = [];
        const progressEvents: Array<{ current: number; total: number; sourceId: string }> = [];

        const delays: Record<string, number> = {
            'src-1': 60,
            'src-2': 10,
            'src-3': 30,
            'src-4': 5,
            'src-5': 15,
            'src-6': 20
        };

        const sourceFetcher = async (source: NewsSource): Promise<NewsArticle[]> => {
            active++;
            peakActive = Math.max(peakActive, active);
            await new Promise((r) => setTimeout(r, delays[source.id]));
            active--;
            completionOrder.push(source.id);
            return [
                {
                    id: `https://example.com/${source.id}/1`,
                    link: `https://example.com/${source.id}/1`,
                    title: `Item from ${source.name}`,
                    pubDate: new Date(Date.now() - delays[source.id] * 1000),
                    sourceId: source.id,
                    source: source.name,
                    content: ''
                }
            ];
        };

        const result = await fetchNewsWithStatus(
            sources,
            (current, total, status) => {
                progressEvents.push({ current, total, sourceId: status.sourceId });
            },
            { concurrency: 2, sourceFetcher }
        );

        expect(SOURCE_CONCURRENCY_LIMIT).toBeGreaterThanOrEqual(2);
        expect(peakActive).toBeLessThanOrEqual(2);
        expect(result.items).toHaveLength(6);
        expect(result.failedSources).toHaveLength(0);
        // src-2 (10ms) must finish before src-1 (60ms)
        expect(completionOrder.indexOf('src-2')).toBeLessThan(completionOrder.indexOf('src-1'));
        expect(progressEvents.map((e) => e.current)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(progressEvents.every((e) => e.total === 6)).toBe(true);
    });

    it('preserves partial feed items and records failed sources', async () => {
        const sources = makeSources(3);
        const sourceFetcher = async (source: NewsSource): Promise<NewsArticle[]> => {
            if (source.id === 'src-2') {
                throw new Error('Network timeout');
            }
            return [
                {
                    id: `https://example.com/${source.id}/a`,
                    link: `https://example.com/${source.id}/a`,
                    title: `Headline ${source.id}`,
                    pubDate: new Date(),
                    sourceId: source.id,
                    source: source.name,
                    content: ''
                }
            ];
        };

        const result = await fetchNewsWithStatus(sources, null, { concurrency: 3, sourceFetcher });

        expect(result.items).toHaveLength(2);
        expect(result.failedSources).toHaveLength(1);
        expect(result.failedSources[0].sourceId).toBe('src-2');
        expect(result.failedSources[0].error).toContain('Network timeout');
    });

    it('cancels pending work when aborted and does not report stale progress', async () => {
        const sources = makeSources(5);
        const controller = new AbortController();
        const started: string[] = [];
        const onProgress = vi.fn();

        const sourceFetcher = async (
            source: NewsSource,
            { signal }: { signal?: AbortSignal } = {}
        ): Promise<NewsArticle[]> => {
            started.push(source.id);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    resolve([
                        {
                            id: `https://example.com/${source.id}/1`,
                            link: `https://example.com/${source.id}/1`,
                            title: source.name,
                            pubDate: new Date(),
                            sourceId: source.id,
                            source: source.name,
                            content: ''
                        }
                    ]);
                }, 50);

                signal?.addEventListener(
                    'abort',
                    () => {
                        clearTimeout(timer);
                        const err = new Error('Aborted');
                        err.name = 'AbortError';
                        reject(err);
                    },
                    { once: true }
                );
            });
        };

        const promise = fetchNewsWithStatus(sources, onProgress, {
            concurrency: 2,
            signal: controller.signal,
            sourceFetcher
        });

        setTimeout(() => controller.abort(), 10);

        await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
        expect(started.length).toBeLessThanOrEqual(2);
        expect(onProgress).not.toHaveBeenCalled();
    });
});


const makeResponse = (body: string, contentType = 'text/html; charset=utf-8', status = 200) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        headers: {
            get: (key: string) => (key.toLowerCase() === 'content-type' ? contentType : null)
        },
        text: async () => body,
        arrayBuffer: async () => new TextEncoder().encode(body).buffer
    }) as unknown as Response;

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>দৈনিক পরীক্ষা | বাংলা খবর</title>
    <link>https://testportal.com.bd</link>
    <item>
      <title>ঢাকায় নতুন মেট্রোরেল স্টেশন চালু হয়েছে আজ</title>
      <link>https://testportal.com.bd/news/1</link>
      <pubDate>${new Date().toUTCString()}</pubDate>
      <description>বিস্তারিত সংবাদ এখানে রয়েছে।</description>
    </item>
    <item>
      <title>বাংলাদেশ ক্রিকেট দলের নতুন স্কোয়াড ঘোষণা</title>
      <link>https://testportal.com.bd/news/2</link>
      <pubDate>${new Date().toUTCString()}</pubDate>
      <description>খেলাধুলার খবর।</description>
    </item>
  </channel>
</rss>`;

describe('source URL normalization, ID generation & deduplication', () => {
    it('normalizes valid URLs and rejects invalid non-URL text', () => {
        expect(normalizeSourceUrl('kalerkantho.com')).toBe('https://kalerkantho.com/');
        expect(normalizeSourceUrl('https://www.prothomalo.com/sports')).toBe('https://www.prothomalo.com/sports');
        expect(normalizeSourceUrl('কালের কণ্ঠ')).toBeNull();
        expect(normalizeSourceUrl('')).toBeNull();
    });

    it('generates distinct IDs for subdomains and section pages', () => {
        expect(generateSourceId('https://bangla.bdnews24.com')).toBe('bangla-bdnews24');
        expect(generateSourceId('https://en.prothomalo.com')).toBe('en-prothomalo');
        expect(generateSourceId('https://www.prothomalo.com/sports')).toBe('prothomalo-sports');
        expect(generateSourceId('https://www.prothomalo.com/feed/')).toBe('prothomalo');
    });

    it('deduplicates by ID, normalized feed URL, or homepage', () => {
        const existing = [
            { id: 'prothom-alo', name: 'প্রথম আলো', url: 'https://www.prothomalo.com/feed/', homepage: 'https://www.prothomalo.com' }
        ];
        expect(findDuplicateSource(existing, { id: 'other', url: 'https://prothomalo.com/feed' })).toBeTruthy();
        expect(findDuplicateSource(existing, { id: 'prothom-alo', url: 'https://other.com/rss' })).toBeTruthy();
        expect(findDuplicateSource(existing, { id: 'prothomalo-sports', url: 'https://prothomalo.com/sports/feed', homepage: 'https://prothomalo.com/sports' })).toBeNull();
    });

    it('exposes curated popular Bangla news sources', () => {
        expect(POPULAR_BANGLA_SOURCES.length).toBeGreaterThanOrEqual(10);
        for (const src of POPULAR_BANGLA_SOURCES) {
            expect(src.id).toBeTruthy();
            expect(src.name).toBeTruthy();
            expect(src.homepage).toMatch(/^https?:\/\//);
        }
    });
});

describe('discoverSource & testSource enhancements', () => {
    it('supports direct RSS feed URLs and extracts channel title, homepage, and sample headlines', async () => {
        const fetchImpl = vi.fn(async () => makeResponse(SAMPLE_RSS, 'application/rss+xml')) as unknown as typeof fetch;
        const stages: string[] = [];

        const result = await discoverSource('https://testportal.com.bd/rss.xml', {
            fetchImpl,
            onStage: (s) => stages.push(s)
        });

        expect(result.fetchMode).toBe('rss');
        expect(result.url).toBe('https://testportal.com.bd/rss.xml');
        expect(result.homepage).toBe('https://testportal.com.bd/');
        expect(result.name).toBe('দৈনিক পরীক্ষা');
        expect(result.articleCount).toBe(2);
        expect(result.sampleHeadlines).toHaveLength(2);
        expect(stages.length).toBeGreaterThan(0);
    });

    it('filters out comments feeds and returns multiple valid discovered feeds', async () => {
        const html = `<!doctype html>
        <html>
          <head>
            <meta property="og:site_name" content="বাংলা পোর্টাল" />
            <link rel="alternate" type="application/rss+xml" title="Comments Feed" href="/comments/feed/" />
            <link rel="alternate" type="application/rss+xml" title="মূল ফিড" href="/feed/" />
            <link rel="alternate" type="application/rss+xml" title="খেলাধুলা" href="/sports/feed/" />
          </head>
          <body><main><p>হোমপেজ</p></main></body>
        </html>`;

        const sportsRss = `<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>খেলাধুলা</title>
          <item><title>বিশ্বকাপ ফুটবলের প্রস্তুতি শুরু</title><link>https://portal.bd/s/1</link><pubDate>${new Date().toUTCString()}</pubDate></item>
        </channel></rss>`;

        const fetchImpl = vi.fn(async (reqUrl: string | URL | Request) => {
            const u = decodeURIComponent(String(reqUrl));
            if (u.includes('/comments/feed')) {
                throw new Error('Should not probe comments feed');
            }
            if (u.includes('/sports/feed')) {
                return makeResponse(sportsRss, 'application/rss+xml');
            }
            if (u.includes('/feed')) {
                return makeResponse(SAMPLE_RSS, 'application/rss+xml');
            }
            return makeResponse(html, 'text/html');
        }) as unknown as typeof fetch;

        const result = await discoverSource('portal.bd', { fetchImpl });

        expect(result.name).toBe('বাংলা পোর্টাল');
        expect(result.fetchMode).toBe('rss');
        expect(result.availableFeeds).toHaveLength(2);
        expect(result.url).toBe('https://portal.bd/feed/');
        expect(result.articleCount).toBe(2);
    });

    it('falls back to Google News RSS only when article URLs decode to readable publisher pages', async () => {
        const modernRaw = `\x08\x13\x22\x10AU_yqLReadablePortalToken`;
        const token = btoa(modernRaw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const googleRss = `<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>Google News</title>
          <item><title>ব্লকড সাইটের গুরুত্বপূর্ণ খবর - Readable Portal</title><link>https://news.google.com/rss/articles/${token}?oc=5</link><pubDate>${new Date().toUTCString()}</pubDate></item>
        </channel></rss>`;

        const articleHtml = `<!DOCTYPE html><html><head><title>ব্লকড সাইটের গুরুত্বপূর্ণ খবর</title></head><body><article><p>এটি একটি পূর্ণাঙ্গ সংবাদ প্রতিবেদন যা সফলভাবে লোড হয়েছে। বিস্তারিত খবরে আরও অনেক গুরুত্বপূর্ণ তথ্য রয়েছে যা পাঠকদের জন্য অত্যন্ত উপযোগী।</p></article></body></html>`;

        const fetchImpl = vi.fn(async (reqUrl: string | URL | Request, init?: RequestInit) => {
            const u = decodeURIComponent(String(reqUrl));
            if (u.includes('news.google.com/rss/search')) {
                return makeResponse(googleRss, 'application/rss+xml');
            }
            if (u.includes('news.google.com/articles/')) {
                return makeResponse('<html><c-wiz data-n-a-sg="sig1" data-n-a-ts="1796664464"></c-wiz></html>', 'text/html');
            }
            if (u.includes('DotsSplashUi/data/batchexecute') && init?.method === 'POST') {
                return makeResponse(
                    `)]}'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https://readableportal.com.bd/news/story-1\\",1]",null,null,null,"generic"]]`,
                    'application/json'
                );
            }
            if (u.includes('readableportal.com.bd/news/story-1')) {
                return makeResponse(articleHtml, 'text/html');
            }
            return makeResponse('<html><title>Just a moment...</title>cf-browser-verification</html>', 'text/html', 403);
        }) as unknown as typeof fetch;

        const result = await discoverSource('readableportal.com.bd', { fetchImpl });

        expect(result.fetchMode).toBe('google-news');
        expect(result.url).toBeNull();
        expect(result.articleCount).toBe(1);
        expect(result.sampleHeadlines![0]).toBe('ব্লকড সাইটের গুরুত্বপূর্ণ খবর');
    });

    it('rejects Google News fallback when decoded publisher pages are Cloudflare-blocked', async () => {
        const modernRaw = `\x08\x13\x22\x10AU_yqLBlockedPortalToken`;
        const token = btoa(modernRaw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const googleRss = `<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>Google News</title>
          <item><title>ব্লকড সাইটের খবর - Blocked Portal</title><link>https://news.google.com/rss/articles/${token}?oc=5</link><pubDate>${new Date().toUTCString()}</pubDate></item>
        </channel></rss>`;

        const fetchImpl = vi.fn(async (reqUrl: string | URL | Request, init?: RequestInit) => {
            const u = decodeURIComponent(String(reqUrl));
            if (u.includes('news.google.com/rss/search')) {
                return makeResponse(googleRss, 'application/rss+xml');
            }
            if (u.includes('news.google.com/articles/')) {
                return makeResponse('<html><c-wiz data-n-a-sg="sig1" data-n-a-ts="1796664464"></c-wiz></html>', 'text/html');
            }
            if (u.includes('DotsSplashUi/data/batchexecute') && init?.method === 'POST') {
                return makeResponse(
                    `)]}'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https://blockedportal.com.bd/news/story-1\\",1]",null,null,null,"generic"]]`,
                    'application/json'
                );
            }
            return makeResponse('<html><title>Just a moment...</title>cf-browser-verification</html>', 'text/html', 403);
        }) as unknown as typeof fetch;

        await expect(discoverSource('blockedportal.com.bd', { fetchImpl })).rejects.toThrow();
    });

    it('rejects invalid input with a clear Bengali error message', async () => {
        await expect(discoverSource('not a valid url')).rejects.toThrow(/সঠিক ওয়েবসাইট বা RSS/);
    });

    it('supports live testSource diagnostics', async () => {
        const fetchImpl = vi.fn(async (reqUrl: string | URL | Request) => {
            if (String(reqUrl).includes('rss.xml')) {
                return makeResponse(SAMPLE_RSS, 'application/rss+xml');
            }
            return makeResponse('<html><body></body></html>', 'text/html');
        }) as unknown as typeof fetch;

        const diag = await testSource(
            { id: 'test', name: 'টেস্ট', url: 'https://testportal.com.bd/rss.xml', homepage: 'https://testportal.com.bd' },
            { fetchImpl }
        );

        expect(diag.ok).toBe(true);
        expect(diag.fetchMode).toBe('rss');
        expect(diag.count).toBe(2);
        expect(diag.sampleHeadlines).toHaveLength(2);
    });
});

describe('parseHomepageHtml cleanup & filtering', () => {
    it('extracts clean headline text without glued rank/badge labels and skips video/archive paths', () => {
        const html = `
            <!doctype html>
            <html><body>
                <article>
                    <a href="/online/national/2026/12/02/99999">
                        <span class="rank">২</span>
                        <h3>ঢাকায় নতুন মেট্রোরেল লাইনের কাজ শুরু হয়েছে</h3>
                        <span class="badge">আনকাট</span>
                    </a>
                </article>
                <article>
                    <a href="/video/12345">
                        <h3>ভিডিও শিরোনাম যা পাঠ্য সংবাদ নয়</h3>
                    </a>
                </article>
                <article>
                    <a href="/multimedia/video/67890">
                        <h3>মাল্টিমিডিয়া ভিডিও শিরোনাম যা বাদ পড়া উচিত</h3>
                    </a>
                </article>
            </body></html>
        `;
        const items = parseHomepageHtml(html, {
            id: 'kaler-kantho',
            name: 'কালের কণ্ঠ',
            homepage: 'https://www.kalerkantho.com',
            color: '#0f766e',
        });

        expect(items).toHaveLength(1);
        expect(items[0].title).toBe('ঢাকায় নতুন মেট্রোরেল লাইনের কাজ শুরু হয়েছে');
    });

    it('strips glued rank prefixes and section badges from Kaler Kantho style homepage links', () => {
        const html = `
            <html><body>
                <article>
                    <a href="/online/country-news/2026/12/03/99111">
                        <span>২১</span>
                        <p>সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু</p>
                        <span>সারাবাংলা</span>
                    </a>
                </article>
            </body></html>
        `;
        const items = parseHomepageHtml(html, {
            id: 'kaler-kantho',
            name: 'কালের কণ্ঠ',
            homepage: 'https://www.kalerkantho.com',
            color: '#0f766e',
        });

        expect(items).toHaveLength(1);
        expect(items[0].title).toBe('সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু');
        expect(cleanExtractedHeadline('২১সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যুসারাবাংলা'))
            .toBe('সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু');
        // Legitimate numbers and ordinals must be preserved
        expect(cleanExtractedHeadline('২১শে ফেব্রুয়ারি উপলক্ষে ঢাকায় নানা আয়োজন'))
            .toBe('২১শে ফেব্রুয়ারি উপলক্ষে ঢাকায় নানা আয়োজন');
        expect(cleanExtractedHeadline('২১ ফেব্রুয়ারি ভাষা শহীদদের প্রতি শ্রদ্ধা'))
            .toBe('২১ ফেব্রুয়ারি ভাষা শহীদদের প্রতি শ্রদ্ধা');
    });

    it('deduplicates identical canonical article URLs across duplicate source entries', async () => {
        const sources: NewsSource[] = [
            { id: 'kaler-kantho', name: 'কালের কণ্ঠ', url: 'https://www.kalerkantho.com/rss.xml', homepage: 'https://www.kalerkantho.com', color: '#0f766e' },
            { id: 'kalerkantho', name: 'কালের কণ্ঠ', url: 'https://www.kalerkantho.com', homepage: 'https://www.kalerkantho.com', color: '#2563eb' },
        ];
        const result = await fetchNewsWithStatus(sources, null, {
            sourceFetcher: async (source) => ([
                {
                    id: `${source.id}-1`,
                    title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                    link: 'https://www.kalerkantho.com/online/country-news/2026/12/03/99111',
                    pubDate: source.id === 'kaler-kantho' ? '2026-12-03T06:00:00Z' : null,
                    isDateUnknown: source.id !== 'kaler-kantho',
                    content: 'বিস্তারিত দেখতে ক্লিক করুন...',
                    source: source.name,
                    sourceId: source.id,
                    sourceColor: source.color,
                } as NewsArticle,
            ]),
        });

        expect(result.items).toHaveLength(1);
        expect(result.items[0].isDateUnknown).toBe(false);
    });

    it('drops homepage articles older than 3 days while retaining recent articles', () => {
        const recentIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const oldIso = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
        const html = `
            <html><head>
                <script type="application/ld+json">${JSON.stringify({
                    '@type': 'ItemList',
                    itemListElement: [
                        {
                            headline: 'সাম্প্রতিক গুরুত্বপূর্ণ সংবাদ শিরোনাম যা তিন দিনের মধ্যে প্রকাশিত',
                            url: 'https://www.kalerkantho.com/online/national/recent-1',
                            datePublished: recentIso,
                        },
                        {
                            headline: 'পাঁচ দিন আগের পুরনো সংবাদ শিরোনাম যা বাদ পড়া উচিত',
                            url: 'https://www.kalerkantho.com/online/national/old-1',
                            datePublished: oldIso,
                        },
                    ],
                })}</script>
            </head><body>
                <article>
                    <a href="/online/national/dom-old-2">
                        <h2>চার দিন আগের আরেকটি পুরনো সংবাদ যা বাদ দিতে হবে</h2>
                    </a>
                    <time datetime="${oldIso}">৫ দিন আগে</time>
                </article>
            </body></html>
        `;

        const items = parseHomepageHtml(html, {
            id: 'kaler-kantho',
            name: 'কালের কণ্ঠ',
            homepage: 'https://www.kalerkantho.com',
            color: '#0f766e',
        });

        expect(items).toHaveLength(1);
        expect(items[0].link).toContain('recent-1');
    });

    it('filters out articles older than 3 days in fetchNewsWithStatus', async () => {
        const recentDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
        const oldDate = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
        const sources = makeSources(1);

        const result = await fetchNewsWithStatus(sources, null, {
            sourceFetcher: async (source) => ([
                {
                    id: 'recent-1',
                    link: 'https://example.com/recent-1',
                    title: 'Recent News Within 3 Days',
                    pubDate: recentDate,
                    isDateUnknown: false,
                    sourceId: source.id,
                    source: source.name,
                    content: '',
                },
                {
                    id: 'old-1',
                    link: 'https://example.com/old-1',
                    title: 'Old News Older Than 3 Days',
                    pubDate: oldDate,
                    isDateUnknown: false,
                    sourceId: source.id,
                    source: source.name,
                    content: '',
                },
            ]),
        });

        expect(result.items.map((a) => a.id)).toEqual(['recent-1']);
    });

    it('respects custom maxAgeDays option in fetchNewsWithStatus', async () => {
        const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
        const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
        const sources = makeSources(1);

        const result = await fetchNewsWithStatus(sources, null, {
            maxAgeDays: 7,
            sourceFetcher: async (source) => ([
                {
                    id: 'five-days',
                    link: 'https://example.com/five-days',
                    title: 'Five Days Old News',
                    pubDate: fiveDaysAgo,
                    isDateUnknown: false,
                    sourceId: source.id,
                    source: source.name,
                    content: '',
                },
                {
                    id: 'ten-days',
                    link: 'https://example.com/ten-days',
                    title: 'Ten Days Old News',
                    pubDate: tenDaysAgo,
                    isDateUnknown: false,
                    sourceId: source.id,
                    source: source.name,
                    content: '',
                },
            ]),
        });

        expect(result.items.map((a) => a.id)).toEqual(['five-days']);
    });
});

describe('cross-host/subdomain redirect URL resolution', () => {
    it('resolves relative homepage links and images against <link rel="canonical"> when source homepage redirects to a subdomain', () => {
        const html = `
            <!doctype html>
            <html>
                <head>
                    <link rel="canonical" href="https://bangla.thedailystar.net/" />
                    <meta property="og:url" content="https://bangla.thedailystar.net/node/27" />
                </head>
                <body>
                    <article>
                        <img src="/sites/default/files/food-waste.jpg" />
                        <h2>
                            <a href="/business/news-3988466">বাড়তি রান্না, প্লেটে উচ্ছিষ্ট: জনপ্রতি বছরে ৮৩ কেজি খাবার অপচয়</a>
                        </h2>
                    </article>
                </body>
            </html>
        `;

        const items = parseHomepageHtml(html, {
            id: 'daily-star',
            name: 'ডেইলি স্টার বাংলা',
            homepage: 'https://www.thedailystar.net/bangla',
            color: '#0891b2',
        });

        expect(items).toHaveLength(1);
        expect(items[0].link).toBe('https://bangla.thedailystar.net/business/news-3988466');
        expect(items[0].image).toBe('https://bangla.thedailystar.net/sites/default/files/food-waste.jpg');
    });

    it('resolves relative homepage links against finalUrl when HTTP fetch follows a cross-host redirect', () => {
        const html = `
            <!doctype html>
            <html>
                <body>
                    <article>
                        <h2>
                            <a href="/economy/news-12345">নতুন অর্থনৈতিক নীতিমালা ঘোষণা করা হয়েছে আজ সকালে</a>
                        </h2>
                    </article>
                </body>
            </html>
        `;

        const items = parseHomepageHtml(
            html,
            {
                id: 'bonikbarta',
                name: 'বণিক বার্তা',
                homepage: 'https://bonikbarta.net',
                color: '#1e3a8a',
            },
            { finalUrl: 'https://www.bonikbarta.com/' }
        );

        expect(items).toHaveLength(1);
        expect(items[0].link).toBe('https://www.bonikbarta.com/economy/news-12345');
    });

    it('falls back to og:url origin when canonical is absent and source redirected across subdomains', () => {
        const html = `
            <!doctype html>
            <html>
                <head>
                    <meta property="og:url" content="https://bangla.example.com/node/27" />
                </head>
                <body>
                    <article>
                        <h2>
                            <a href="/business/news-999">সাবডোমেইন রিডাইরেক্টে সঠিক আর্টিকেল লিংক তৈরি হওয়া উচিত</a>
                        </h2>
                    </article>
                </body>
            </html>
        `;

        const items = parseHomepageHtml(html, {
            id: 'example-bn',
            name: 'Example Bangla',
            homepage: 'https://www.example.com/bangla',
            color: '#0891b2',
        });

        expect(items).toHaveLength(1);
        expect(items[0].link).toBe('https://bangla.example.com/business/news-999');
    });

    it('resolves relative feed links against xml:base and channel link', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
            <rss version="2.0" xml:base="https://bangla.thedailystar.net/">
                <channel>
                    <title>The Daily Star</title>
                    <link>https://bangla.thedailystar.net/</link>
                    <item>
                        <title>বাড়তি রান্না, প্লেটে উচ্ছিষ্ট: জনপ্রতি বছরে ৮৩ কেজি খাবার অপচয়</title>
                        <link>/business/news-3988466</link>
                        <description>খাবার অপচয় রোধে সচেতনতা বাড়ানোর আহ্বান জানানো হয়েছে।</description>
                    </item>
                </channel>
            </rss>`;

        const items = parseFeedXml(xml, {
            id: 'daily-star',
            name: 'ডেইলি স্টার বাংলা',
            homepage: 'https://www.thedailystar.net/bangla',
            url: 'https://www.thedailystar.net/bangla/feed',
            color: '#0891b2',
        }, { allowOld: true });

        expect(items).toHaveLength(1);
        expect(items[0].link).toBe('https://bangla.thedailystar.net/business/news-3988466');
    });

    it('uses canonical bangla.thedailystar.net URL in DEFAULT_SOURCES', () => {
        const dailyStar = DEFAULT_SOURCES.find((s) => s.id === 'daily-star');
        expect(dailyStar?.homepage).toBe('https://bangla.thedailystar.net');
        expect(dailyStar?.url).toBe('https://bangla.thedailystar.net/rss.xml');
    });
});
