import { describe, it, expect, afterEach } from 'vitest';
import {
    parseJsonFeed,
    parseWordPressPostsJson,
    parseNewsSitemapXml,
    parseSitemapIndexXml,
} from './universalFeedDiscovery';
import {
    extractArticleFromHtml,
    extractNextPageUrl,
    tryWordPressSinglePostApi,
} from './articleScraper';
import {
    setCustomProxyUrl,
    getCustomProxyUrl,
    getBrowserHeaders,
    fetchResilientTextWithMeta,
    resetProxyHealth,
    isChallengeHtml,
    markHostChallengeDetected,
    wasHostChallengeDetected,
    clearHostChallengeDetected,
} from './scraperHttp';
import { scrapeRenderedHtml, verifyAndScrapeHtml, isTauriDesktop } from './webviewScraper';
import { setupTestDatabase, teardownTestDatabase } from './database/testHelpers';
import {
    getDomainScraperProfile,
    recordDomainScraperOutcome,
    getFeedHttpCache,
    saveFeedHttpCache,
} from './database/repositories/scraperProfileRepository';

const sampleSource = {
    id: 'test-portal',
    name: 'Test Portal',
    color: '#ed1c24',
    homepage: 'https://testportal.example.com',
    url: 'https://testportal.example.com/feed',
};

afterEach(() => {
    setCustomProxyUrl(null);
    resetProxyHealth();
});

describe('Universal Feed Discovery', () => {
    it('parses JSON Feed 1.1 documents into NewsArticle items', () => {
        const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
        const jsonFeed = JSON.stringify({
            version: 'https://jsonfeed.org/version/1.1',
            title: 'Bangla JSON Feed',
            items: [
                {
                    id: '1',
                    url: 'https://testportal.example.com/news/dhaka-metro',
                    title: 'ঢাকায় মেট্রোরেল চলাচল স্বাভাবিক হয়েছে আজ সকালে',
                    content_html: '<p>রাজধানীর মেট্রোরেল চলাচল পুনরায় শুরু হয়েছে।</p>',
                    image: 'https://testportal.example.com/img/metro.jpg',
                    date_published: recentIso,
                },
            ],
        });

        const items = parseJsonFeed(jsonFeed, sampleSource);
        expect(items).toHaveLength(1);
        expect(items[0].title).toContain('মেট্রোরেল');
        expect(items[0].image).toBe('https://testportal.example.com/img/metro.jpg');
        expect(items[0].isDateUnknown).toBe(false);
    });

    it('parses WordPress REST API posts with embedded featured media', () => {
        const recentGmt = new Date(Date.now() - 2 * 3600 * 1000).toISOString().replace('Z', '');
        const wpJson = JSON.stringify([
            {
                id: 101,
                link: 'https://testportal.example.com/2026/12/cricket-win/',
                date_gmt: recentGmt,
                title: { rendered: 'বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়' },
                content: { rendered: '<p>মিরপুরে দুর্দান্ত জয়ে সিরিজ নিশ্চিত করেছে বাংলাদেশ।</p>' },
                _embedded: {
                    'wp:featuredmedia': [{ source_url: 'https://testportal.example.com/wp-content/uploads/win.jpg' }],
                },
            },
        ]);

        const items = parseWordPressPostsJson(wpJson, sampleSource);
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe('বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়');
        expect(items[0].image).toBe('https://testportal.example.com/wp-content/uploads/win.jpg');
        expect(items[0].content).toContain('মিরপুরে দুর্দান্ত জয়ে');
    });

    it('parses Google News Sitemap XML documents', () => {
        const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
        const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
                xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"
                xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
            <url>
                <loc>https://testportal.example.com/national/rain-alert</loc>
                <news:news>
                    <news:publication_date>${recentIso}</news:publication_date>
                    <news:title>সারা দেশে ভারী বৃষ্টির পূর্বাভাস আবহাওয়া অফিসের</news:title>
                </news:news>
                <image:image>
                    <image:loc>https://testportal.example.com/img/rain.jpg</image:loc>
                </image:image>
            </url>
        </urlset>`;

        const items = parseNewsSitemapXml(sitemapXml, sampleSource);
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe('সারা দেশে ভারী বৃষ্টির পূর্বাভাস আবহাওয়া অফিসের');
        expect(items[0].link).toBe('https://testportal.example.com/national/rain-alert');
        expect(items[0].image).toBe('https://testportal.example.com/img/rain.jpg');
    });

    it('expands sitemapindex newest-first and uses image:caption headlines when news:title is absent', () => {
        const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
        <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
            <sitemap><loc>https://bangla.bdnews24.com/sitemap/sitemap-static-pages.xml</loc></sitemap>
            <sitemap><loc>https://bangla.bdnews24.com/sitemap/sitemap-section.xml</loc></sitemap>
            <sitemap><loc>https://bangla.bdnews24.com/sitemap/sitemap-daily-2026-12-20.xml</loc><lastmod>2026-12-20T23:59:59Z</lastmod></sitemap>
            <sitemap><loc>https://bangla.bdnews24.com/sitemap/sitemap-daily-2026-12-22.xml</loc><lastmod>2026-12-22T14:00:00Z</lastmod></sitemap>
        </sitemapindex>`;
        const childUrls = parseSitemapIndexXml(indexXml, 'https://bangla.bdnews24.com/sitemap.xml');
        expect(childUrls).toEqual([
            'https://bangla.bdnews24.com/sitemap/sitemap-daily-2026-12-22.xml',
            'https://bangla.bdnews24.com/sitemap/sitemap-daily-2026-12-20.xml',
        ]);

        const recentIso = new Date(Date.now() - 3600 * 1000).toISOString();
        const dailyXml = `<?xml version="1.0" encoding="UTF-8"?>
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
                xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
            <url>
                <loc>https://bangla.bdnews24.com/tech/0b30wm7wdq</loc>
                <image:image>
                    <image:loc>https://media.assettype.com/bdnews24/photo.jpg</image:loc>
                    <image:caption><![CDATA[সব তথ্য না মুছে একটি সাইটের ক্যাশ ও কুকি মুছবেন যেভাবে]]></image:caption>
                </image:image>
                <lastmod>${recentIso}</lastmod>
            </url>
        </urlset>`;
        const items = parseNewsSitemapXml(dailyXml, {
            ...sampleSource,
            homepage: 'https://bangla.bdnews24.com',
        });
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe('সব তথ্য না মুছে একটি সাইটের ক্যাশ ও কুকি মুছবেন যেভাবে');
        expect(items[0].image).toBe('https://media.assettype.com/bdnews24/photo.jpg');
    });

    it('uses an honest desktop reader User-Agent on attempt 0 and rotates to a browser UA on retry', () => {
        const first = getBrowserHeaders(undefined, 0)['User-Agent'];
        const second = getBrowserHeaders(undefined, 1)['User-Agent'];
        expect(first).toContain('BanglaNews/');
        expect(first).not.toContain('Chrome/');
        expect(second).toContain('Mozilla/5.0');
    });
});

describe('Expanded Article Extractors', () => {
    it('extracts Microdata [itemprop="articleBody"] content', async () => {
        const html = `<!doctype html><html><head><title>Microdata News</title></head><body>
            <article>
                <h1 itemprop="headline">রাজধানীতে নতুন প্রযুক্তি পার্কের উদ্বোধন অনুষ্ঠিত</h1>
                <div itemprop="articleBody">
                    <p>রাজধানী ঢাকায় দেশের সর্ববৃহৎ তথ্যপ্রযুক্তি ও উদ্ভাবন পার্কের আনুষ্ঠানিক উদ্বোধন করা হয়েছে। এই পার্কে তরুণ উদ্যোক্তা ও সফটওয়্যার প্রকৌশলীদের জন্য আধুনিক কর্মপরিবেশ ও গবেষণাগার তৈরি করা হয়েছে।</p>
                    <p>সংশ্লিষ্ট কর্মকর্তারা জানিয়েছেন, আগামী তিন বছরে এখানে পঞ্চাশ হাজারের বেশি নতুন কর্মসংস্থান সৃষ্টি হবে এবং সফটওয়্যার রপ্তানি আয় দ্বিগুণ হবে বলে আশা করা হচ্ছে।</p>
                </div>
            </article>
        </body></html>`;

        const extracted = await extractArticleFromHtml(html, 'https://example.com/tech-park');
        expect(extracted?.best?.content).toContain('তথ্যপ্রযুক্তি ও উদ্ভাবন পার্কের');
    });

    it('extracts Nuxt 3 #__NUXT_DATA__ embedded article payloads', async () => {
        const longBody = '<p>ঢাকা বিশ্ববিদ্যালয়ে আন্তর্জাতিক বিজ্ঞান সম্মেলন শুরু হয়েছে আজ সকালে। দেশ-বিদেশের তিন শতাধিক গবেষক ও বিজ্ঞানী এতে অংশগ্রহণ করেছেন এবং জলবায়ু পরিবর্তন মোকাবিলায় নতুন প্রযুক্তির ব্যবহার নিয়ে প্রবন্ধ উপস্থাপন করছেন।</p><p>সম্মেলনের মূল প্রবন্ধে বক্তারা বলেন, টেকসই উন্নয়নের জন্য নবায়নযোগ্য জ্বালানি ও কৃত্রিম বুদ্ধিমত্তার সমন্বিত ব্যবহার এখন সময়ের দাবি।</p>';
        const html = `<!doctype html><html><head><title>Nuxt SPA News</title></head><body>
            <div id="__nuxt"></div>
            <script id="__NUXT_DATA__" type="application/json">${JSON.stringify(['meta', longBody])}</script>
        </body></html>`;

        const extracted = await extractArticleFromHtml(html, 'https://nuxtnews.example.com/science');
        expect(extracted?.best?.strategy).toBe('nuxt-remix');
        expect(extracted?.best?.content).toContain('আন্তর্জাতিক বিজ্ঞান সম্মেলন');
    });

    it('detects same-origin multi-page article rel="next" links', () => {
        const doc = new DOMParser().parseFromString(
            `<html><head><link rel="next" href="/story/budget-2026?page=2"></head><body></body></html>`,
            'text/html'
        );
        const next = extractNextPageUrl(doc, 'https://example.com/story/budget-2026');
        expect(next).toBe('https://example.com/story/budget-2026?page=2');
    });

    it('extracts full article via WordPress single-post REST API', async () => {
        const wpPayload = JSON.stringify([
            {
                title: { rendered: 'ওয়ার্ডপ্রেস পোর্টালের পূর্ণাঙ্গ সংবাদ প্রতিবেদন' },
                content: {
                    rendered:
                        '<p>দেশের কৃষি খাতে আধুনিক যন্ত্রপাতির ব্যবহার দ্রুত বাড়ছে। কৃষকরা এখন ড্রোন ও স্মার্ট সেচ ব্যবস্থা ব্যবহার করে ফসলের উৎপাদনশীলতা উল্লেখযোগ্য হারে বৃদ্ধি করতে সক্ষম হচ্ছেন।</p>',
                },
                date: '2026-12-01T12:00:00Z',
                _embedded: {
                    'wp:featuredmedia': [{ source_url: 'https://wpnews.example.com/img/farm.jpg' }],
                    author: [{ name: 'নিজস্ব প্রতিবেদক' }],
                },
            },
        ]);

        const result = await tryWordPressSinglePostApi(
            'https://wpnews.example.com/2026/12/modern-farming',
            undefined,
            async () => wpPayload
        );
        expect(result?.strategy).toBe('wp-rest');
        expect(result?.content).toContain('আধুনিক যন্ত্রপাতির ব্যবহার');
        expect(result?.image).toBe('https://wpnews.example.com/img/farm.jpg');
    });
});

describe('Browser Safety, Custom Proxy, ETag 304 & Adaptive Domain Memory', () => {
    it('webviewScraper safely returns null in browser mode without throwing', async () => {
        expect(isTauriDesktop()).toBe(false);
        const html = await scrapeRenderedHtml('https://example.com/article');
        expect(html).toBeNull();

        const verified = await verifyAndScrapeHtml('https://example.com/article');
        expect(verified.html).toBeNull();
        expect(verified.cancelled).toBe(false);
        expect(verified.error).toBeTruthy();
    });

    it('detects Cloudflare challenge HTML and tracks challenged hostnames', () => {
        const cfHtml = `<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="challenge-running">Checking your browser before accessing...</div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script></body></html>`;
        const normalHtml = `<!DOCTYPE html><html><head><title>সংবাদ</title></head><body><article><h1>ঢাকায় বৃষ্টি</h1><p>আজ সকাল থেকে রাজধানী ঢাকায় বৃষ্টি হচ্ছে।</p></article></body></html>`;

        expect(isChallengeHtml(cfHtml)).toBe(true);
        expect(isChallengeHtml(normalHtml)).toBe(false);

        const targetUrl = 'https://www.cf-protected-news.example/article/123';
        clearHostChallengeDetected(targetUrl);
        expect(wasHostChallengeDetected(targetUrl)).toBe(false);

        markHostChallengeDetected(targetUrl);
        expect(wasHostChallengeDetected('https://cf-protected-news.example/other')).toBe(true);

        clearHostChallengeDetected(targetUrl);
        expect(wasHostChallengeDetected(targetUrl)).toBe(false);
    });

    it('uses custom proxy URL and handles HTTP 304 Not Modified cleanly', async () => {
        setCustomProxyUrl('https://my-worker.example.workers.dev/?url=');
        expect(getCustomProxyUrl()).toBe('https://my-worker.example.workers.dev/?url=');

        let requestedUrl = '';
        let sentEtag: string | null = null;
        const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            requestedUrl = String(input);
            const headers = (init?.headers || {}) as Record<string, string>;
            sentEtag = headers['If-None-Match'] || null;
            return {
                ok: false,
                status: 304,
                headers: new Headers({ etag: '"v2-etag"' }),
                text: async () => '',
            } as Response;
        }) as typeof fetch;

        const res = await fetchResilientTextWithMeta('https://news.example.com/rss.xml', {
            etag: '"v1-etag"',
            fetchImpl: mockFetch,
        });

        expect(requestedUrl).toContain('my-worker.example.workers.dev');
        expect(sentEtag).toBe('"v1-etag"');
        expect(res.notModified).toBe(true);
        expect(res.etag).toBe('"v2-etag"');
    });

    it('persists adaptive domain scraper profiles and feed ETag cache in SQLite', async () => {
        await setupTestDatabase();
        try {
            await recordDomainScraperOutcome('https://www.portal.example.com/news/1', {
                success: true,
                strategy: 'wp-rest',
                usedWebview: false,
            });
            const profile = await getDomainScraperProfile('https://portal.example.com/news/2');
            expect(profile?.preferredStrategy).toBe('wp-rest');
            expect(profile?.successCount).toBe(1);
            expect(profile?.requiresWebview).toBe(false);

            await saveFeedHttpCache('https://portal.example.com/rss.xml', '"abc123"', 'Tue, 01 Dec 2026 10:00:00 GMT');
            const cached = await getFeedHttpCache('https://portal.example.com/rss.xml');
            expect(cached?.etag).toBe('"abc123"');
            expect(cached?.lastModified).toBe('Tue, 01 Dec 2026 10:00:00 GMT');
        } finally {
            await teardownTestDatabase();
        }
    });

    it('drops articles older than 3 days in JSON Feed, WordPress JSON, and News Sitemap parsers', () => {
        const recentIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const oldIso = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
        const source = {
            id: 'test-src',
            name: 'Test Portal',
            color: '#000000',
            homepage: 'https://portal.example.com',
            url: 'https://portal.example.com/feed.json',
        };

        const jsonItems = parseJsonFeed(
            JSON.stringify({
                items: [
                    { url: '/recent', title: 'Recent JSON News Item', date_published: recentIso },
                    { url: '/old', title: 'Old JSON News Item', date_published: oldIso },
                ],
            }),
            source
        );
        expect(jsonItems).toHaveLength(1);
        expect(jsonItems[0].link).toBe('https://portal.example.com/recent');

        const wpItems = parseWordPressPostsJson(
            JSON.stringify([
                { link: 'https://portal.example.com/wp-recent', title: { rendered: 'Recent WP News' }, date_gmt: recentIso.replace('Z', '') },
                { link: 'https://portal.example.com/wp-old', title: { rendered: 'Old WP News' }, date_gmt: oldIso.replace('Z', '') },
            ]),
            source
        );
        expect(wpItems).toHaveLength(1);
        expect(wpItems[0].link).toBe('https://portal.example.com/wp-recent');

        const sitemapItems = parseNewsSitemapXml(
            `<?xml version="1.0" encoding="UTF-8"?>
            <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
                <url><loc>https://portal.example.com/sm-recent</loc><news:news><news:publication_date>${recentIso}</news:publication_date><news:title>Recent Sitemap News</news:title></news:news></url>
                <url><loc>https://portal.example.com/sm-old</loc><news:news><news:publication_date>${oldIso}</news:publication_date><news:title>Old Sitemap News</news:title></news:news></url>
            </urlset>`,
            source
        );
        expect(sitemapItems).toHaveLength(1);
        expect(sitemapItems[0].link).toBe('https://portal.example.com/sm-recent');
    });
});
