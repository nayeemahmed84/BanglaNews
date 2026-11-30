import { describe, it, expect, beforeEach } from 'vitest';
import {
    fetchResilientText,
    isBlockedOrErrorHtml,
    isValidFeedPayload,
    isValidHtmlPayload,
    resolveUrl,
    pickBestSrcsetUrl,
    resetProxyHealth,
} from './scraperHttp';
import {
    extractArticleFromHtml,
    scrapeArticle,
    postProcessContent,
} from './articleScraper';
import { parseFeedXml, parseHomepageHtml } from './newsService';
import { extractImageFromHtml } from './imageScraper';

describe('scraperHttp resilience', () => {
    beforeEach(() => {
        resetProxyHealth();
    });

    it('detects Cloudflare/bot challenge pages and proxy JSON errors as blocked', () => {
        const cfChallenge = `
            <html><head><title>Just a moment...</title></head>
            <body><div id="cf-browser-verification">Checking your browser before accessing... Ray ID: 1234abcd</div></body></html>
        `;
        expect(isBlockedOrErrorHtml(cfChallenge)).toBe(true);
        expect(isValidHtmlPayload(cfChallenge)).toBe(false);

        const proxyJsonErr = JSON.stringify({ error: 'Rate limit exceeded', message: 'Too many requests' });
        expect(isBlockedOrErrorHtml(proxyJsonErr)).toBe(true);

        const realArticle = `<html><body><article><p>${'বাংলাদেশের সংবাদ প্রতিবেদন। '.repeat(20)}</p></article></body></html>`;
        expect(isBlockedOrErrorHtml(realArticle)).toBe(false);
        expect(isValidHtmlPayload(realArticle)).toBe(true);
    });

    it('rejects blocked proxy responses during proxy race and resolves with the valid proxy', async () => {
        const validHtml = `<html><head><title>Valid News</title></head><body><article><p>${'বিস্তারিত সংবাদ প্রতিবেদন এখানে রয়েছে। '.repeat(15)}</p></article></body></html>`;
        const blockedHtml = `<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing Ray ID: 9999aa</body></html>`;

        const providers = [
            {
                id: 'fast-blocked',
                buildUrl: (u) => `https://proxy-a.test/?${encodeURIComponent(u)}`,
                extractText: async (r) => r.text(),
            },
            {
                id: 'slow-valid',
                buildUrl: (u) => `https://proxy-b.test/?${encodeURIComponent(u)}`,
                extractText: async (r) => r.text(),
            },
        ];

        const fetchImpl = async (url) => {
            if (url.startsWith('https://proxy-a.test/')) {
                return { ok: true, status: 200, text: async () => blockedHtml };
            }
            await new Promise((r) => setTimeout(r, 20));
            return { ok: true, status: 200, text: async () => validHtml };
        };

        const result = await fetchResilientText('https://news.example.com/story/1', {
            providers,
            fetchImpl,
            validate: isValidHtmlPayload,
        });

        expect(result).toBe(validHtml);
    });

    it('resolves relative URLs and picks highest-resolution srcset image', () => {
        expect(resolveUrl('/images/news.jpg', 'https://example.com/bangla/123')).toBe('https://example.com/images/news.jpg');
        expect(resolveUrl('//cdn.example.com/pic.webp', 'https://example.com')).toBe('https://cdn.example.com/pic.webp');
        expect(resolveUrl('data:image/gif;base64,R0lGOD', 'https://example.com')).toBeNull();

        const best = pickBestSrcsetUrl(
            '/img/small.jpg 400w, /img/large.jpg 1200w, /img/medium.jpg 800w',
            'https://example.com/article'
        );
        expect(best).toBe('https://example.com/img/large.jpg');
    });
});

describe('newsService robust RSS & homepage parsing', () => {
    const source = {
        id: 'test-news',
        name: 'টেস্ট নিউজ',
        url: 'https://testnews.example.com/rss.xml',
        homepage: 'https://testnews.example.com',
        color: '#123456',
    };

    it('parses malformed RSS with BOM, unescaped ampersands, undeclared media/dc namespaces, and extensionless CDN enclosures', () => {
        const nowRfc = new Date().toUTCString();
        const dirtyRss = `\uFEFF  <!-- stray comment -->
        <rss version="2.0">
          <channel>
            <title>Test & News</title>
            <item>
              <title>অর্থনীতি & বাজার বিশ্লেষণ: নতুন রেকর্ড</title>
              <link>/economy/story-1?a=1&b=2</link>
              <dc:date>${nowRfc}</dc:date>
              <enclosure url="https://cdn.testnews.example.com/img/889922?w=800" type="image/jpeg" />
              <description><![CDATA[<p>দেশের অর্থনীতিতে নতুন গতির সঞ্চার হয়েছে।</p>]]></description>
            </item>
          </channel>
        </rss>`;

        expect(isValidFeedPayload(dirtyRss)).toBe(true);
        const items = parseFeedXml(dirtyRss, source);

        expect(items).toHaveLength(1);
        expect(items[0].title).toBe('অর্থনীতি & বাজার বিশ্লেষণ: নতুন রেকর্ড');
        expect(items[0].link).toBe('https://testnews.example.com/economy/story-1?a=1&b=2');
        expect(items[0].image).toBe('https://cdn.testnews.example.com/img/889922?w=800');
        expect(items[0].isDateUnknown).toBe(false);
    });

    it('parses homepage headlines from wrapped <a><h2> links, JSON-LD ItemList, and strips nav chrome', () => {
        const html = `
        <html>
          <head>
            <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@type": "ItemList",
                "itemListElement": [
                  {
                    "@type": "ListItem",
                    "item": {
                      "headline": "জাতীয় সংসদে নতুন বাজেট প্রস্তাবনা পেশ করা হয়েছে",
                      "url": "/politics/budget-2026",
                      "image": "/uploads/budget.jpg"
                    }
                  }
                ]
              }
            </script>
          </head>
          <body>
            <nav><a href="/about">আমাদের সম্পর্কে বিস্তারিত জানতে ক্লিক করুন</a></nav>
            <main>
              <article class="story-card">
                <a href="sports/cricket-win-2026">
                  <img data-lazy-src="/uploads/cricket.jpg" src="data:image/gif;base64,R0lGOD" />
                  <h2>বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয় উদযাপন</h2>
                </a>
              </article>
            </main>
          </body>
        </html>`;

        const items = parseHomepageHtml(html, source);
        expect(items).toHaveLength(2);
        expect(items.some((i) => i.link === 'https://testnews.example.com/politics/budget-2026' && i.image === 'https://testnews.example.com/uploads/budget.jpg')).toBe(true);
        expect(items.some((i) => i.link === 'https://testnews.example.com/sports/cricket-win-2026' && i.image === 'https://testnews.example.com/uploads/cricket.jpg')).toBe(true);
        // Nav link must be excluded
        expect(items.some((i) => i.link.includes('/about'))).toBe(false);
    });
});

describe('articleScraper multi-strategy extraction', () => {
    it('extracts lead image from og:image and hydrates lazy images & relative URLs inside content', async () => {
        const longPara = 'বাংলাদেশের প্রযুক্তি খাতে উল্লেখযোগ্য অগ্রগতি সাধিত হয়েছে এবং নতুন উদ্যোক্তারা বিশ্ববাজারে নিজেদের অবস্থান শক্ত করছেন। '.repeat(6);
        const html = `
        <html>
          <head>
            <meta property="og:image" content="/media/hero-lead.jpg" />
            <meta name="author" content="নিজস্ব প্রতিবেদক" />
          </head>
          <body>
            <article class="article-content">
              <h1>প্রযুক্তি খাতে নতুন দিগন্ত</h1>
              <p>${longPara}</p>
              <figure>
                <img src="data:image/gif;base64,R0lGOD" data-src="/media/inline-photo.jpg" alt="Tech" />
              </figure>
              <p>দ্বিতীয় অনুচ্ছেদে আরও বিস্তারিত আলোচনা করা হয়েছে। <a href="/related/tech">সম্পর্কিত প্রতিবেদন</a></p>
            </article>
          </body>
        </html>`;

        const extracted = await extractArticleFromHtml(html, 'https://example.com/tech/story-1', 'custom-site');
        expect(extracted?.best).toBeTruthy();
        expect(extracted.best.image).toBe('https://example.com/media/hero-lead.jpg');
        expect(extracted.best.byline).toBe('নিজস্ব প্রতিবেদক');
        expect(extracted.best.contentHtml).toContain('https://example.com/media/inline-photo.jpg');
        expect(extracted.best.contentHtml).toContain('https://example.com/related/tech');
    });

    it('extracts full article from __NEXT_DATA__ Quintype story-elements when DOM is an empty SPA shell', async () => {
        const storyText1 = 'ঢাকায় আজ সকাল থেকে বৃষ্টিপাত শুরু হয়েছে এবং বিভিন্ন এলাকায় জলাবদ্ধতা দেখা দিয়েছে। আবহাওয়া অধিদপ্তর জানিয়েছে আগামী চব্বিশ ঘণ্টায় আরও বৃষ্টি হতে পারে।';
        const storyText2 = 'নগরবাসী অফিস ও স্কুলে যাতায়াতে ভোগান্তির সম্মুখীন হচ্ছেন। সিটি কর্পোরেশনের কর্মীরা পানি নিষ্কাশনে কাজ করছেন।';
        const nextData = {
            props: {
                pageProps: {
                    story: {
                        headline: 'ঢাকায় ভারী বৃষ্টিপাতে জলাবদ্ধতা',
                        'story-elements': [
                            { type: 'text', text: `<p>${storyText1}</p>` },
                            { type: 'text', text: `<p>${storyText2}</p>` },
                        ],
                    },
                },
            },
        };
        const spaHtml = `
        <html>
          <head>
            <meta property="og:image" content="https://cdn.prothomalo.com/rain.jpg" />
            <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script>
          </head>
          <body><div id="__next">Loading...</div></body>
        </html>`;

        const extracted = await extractArticleFromHtml(spaHtml, 'https://www.prothomalo.com/bangladesh/rain', 'prothom-alo');
        expect(extracted?.best).toBeTruthy();
        expect(extracted.best.strategy).toBe('embedded-json');
        expect(extracted.best.content).toContain('আবহাওয়া অধিদপ্তর জানিয়েছে');
        expect(extracted.best.image).toBe('https://cdn.prothomalo.com/rain.jpg');
    });

    it('falls back to AMP URL automatically when primary page content is thin', async () => {
        const thinPrimaryHtml = `
        <html>
          <head>
            <link rel="amphtml" href="/news/story-42/amp" />
            <meta property="og:image" content="https://news.test/lead.jpg" />
          </head>
          <body><article><p>সাবস্ক্রাইব করুন পূর্ণ প্রতিবেদন পড়তে।</p></article></body>
        </html>`;

        const richAmpHtml = `
        <html>
          <body>
            <article>
              <p>${'এটি একটি সম্পূর্ণ এবং বিস্তারিত সংবাদ প্রতিবেদন যা এএমপি সংস্করণ থেকে সফলভাবে সংগ্রহ করা হয়েছে। '.repeat(8)}</p>
            </article>
          </body>
        </html>`;

        const requestedUrls = [];
        const fetcher = async (url) => {
            requestedUrls.push(url);
            if (url.endsWith('/amp')) return richAmpHtml;
            return thinPrimaryHtml;
        };

        const result = await scrapeArticle('https://news.test/news/story-42', 'custom', { fetcher });
        expect(requestedUrls).toEqual([
            'https://news.test/news/story-42',
            'https://news.test/news/story-42/amp',
        ]);
        expect(result).toBeTruthy();
        expect(result.content).toContain('এএমপি সংস্করণ থেকে সফলভাবে সংগ্রহ');
        expect(result.image).toBe('https://news.test/lead.jpg');
    });

    it('preserves common 2-3 character Bangla words in postProcessContent', () => {
        const input = '<p>এই দেশে সব কাজ ঠিকমতো হয় এবং দিন শেষে মানুষ খুশি করে।</p>';
        const processed = postProcessContent(input, 'prothom-alo');
        expect(processed).toContain('হয়');
        expect(processed).toContain('করে');
        expect(processed).toContain('দিন');
        expect(processed).toContain('সব');
    });
});

describe('imageScraper enhanced extraction', () => {
    it('extracts relative og:image and falls back to JSON-LD and srcset', () => {
        const html1 = '<html><head><meta property="og:image" content="/assets/pic.jpg"></head><body></body></html>';
        expect(extractImageFromHtml(html1, 'https://portal.bd/news/1')).toBe('https://portal.bd/assets/pic.jpg');

        const html2 = `<html><head><script type="application/ld+json">{"@type":"NewsArticle","image":{"url":"/ld/photo.webp"}}</script></head><body></body></html>`;
        expect(extractImageFromHtml(html2, 'https://portal.bd/news/2')).toBe('https://portal.bd/ld/photo.webp');
    });
});
