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
    cleanArticleDom,
    hasMultipleArticleBlocks,
} from './articleScraper';
import { isGenericContainerSelector } from './database/repositories/scraperProfileRepository';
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
                buildUrl: (u: string) => `https://proxy-a.test/?${encodeURIComponent(u)}`,
                extractText: async (r: Response) => r.text(),
            },
            {
                id: 'slow-valid',
                buildUrl: (u: string) => `https://proxy-b.test/?${encodeURIComponent(u)}`,
                extractText: async (r: Response) => r.text(),
            },
        ];

        const fetchImpl = (async (url: string) => {
            if (url.startsWith('https://proxy-a.test/')) {
                return { ok: true, status: 200, text: async () => blockedHtml };
            }
            await new Promise((r) => setTimeout(r, 20));
            return { ok: true, status: 200, text: async () => validHtml };
        }) as unknown as typeof fetch;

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
        expect(extracted!.best!.image).toBe('https://example.com/media/hero-lead.jpg');
        expect(extracted!.best!.byline).toBe('নিজস্ব প্রতিবেদক');
        expect(extracted!.best!.contentHtml).toContain('https://example.com/media/inline-photo.jpg');
        expect(extracted!.best!.contentHtml).toContain('https://example.com/related/tech');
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
        expect(extracted!.best!.strategy).toBe('embedded-json');
        expect(extracted!.best!.content).toContain('আবহাওয়া অধিদপ্তর জানিয়েছে');
        expect(extracted!.best!.image).toBe('https://cdn.prothomalo.com/rain.jpg');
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

        const requestedUrls: string[] = [];
        const fetcher = async (url: string) => {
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
        expect(result!.content).toContain('এএমপি সংস্করণ থেকে সফলভাবে সংগ্রহ');
        expect(result!.image).toBe('https://news.test/lead.jpg');
    });

    it('preserves common 2-3 character Bangla words in postProcessContent', () => {
        const input = '<p>এই দেশে সব কাজ ঠিকমতো হয় এবং দিন শেষে মানুষ খুশি করে।</p>';
        const processed = postProcessContent(input, 'prothom-alo');
        expect(processed).toContain('হয়');
        expect(processed).toContain('করে');
        expect(processed).toContain('দিন');
        expect(processed).toContain('সব');
    });

    it('trims duplicate top metadata, Google News banners, inline Read More cards, and Popular/Latest/Tag footers', () => {
        const clutteredHtml = `
            <div>
                <p>প্রকাশিত: ০২:০৬, ১ ডিসেম্বর ২০২৬ , ১ ডিসেম্বর ২০২৬</p>
                <p>নিজস্ব প্রতিবেদক || রাইজিংবিডি.কম</p>
                <p>ফাইল ছবি</p>
                <p><a href="https://news.google.com/publications/CAAq123"><img src="https://cdn.risingbd.com/google-news-follow.png" alt="Follow Google News" /></a></p>
                <p>রাজশাহী বিভাগে গত এক বছরে ৮৬ হাজার ১৫ জনের এইচআইভি পরীক্ষা করে ১২৭ জনের শরীরে ভাইরাসটি শনাক্ত হয়েছে।</p>
                <p>মঙ্গলবার ১ ডিসেম্বর বিশ্ব এইডস দিবস। রাজশাহী বিভাগের এইচআইভি সংক্রমণের পরিসংখ্যান বিশ্লেষণে দেখা যায়, আক্রান্ত শনাক্তের সংখ্যায় রাজশাহী জেলা অন্য জেলাগুলোর তুলনায় অনেক এগিয়ে।</p>
                <div class="inline-related">
                    <h3>আরো পড়ুন</h3>
                    <a href="https://www.risingbd.com/health/1"><img src="https://cdn.risingbd.com/thumb1.jpg" /><span>বিষণ্নতা নিয়ে নতুন তথ্য দিলেন বিজ্ঞানীরা</span></a>
                    <a href="https://www.risingbd.com/health/2"><img src="https://cdn.risingbd.com/thumb2.jpg" /><span>নোবিপ্রবিতে ১৩১ প্রজাতি বন্যপ্রাণী শনাক্ত</span></a>
                </div>
                <p>চিকিৎসকরা বলছেন, নিয়মিত পরীক্ষা ও সচেতনতা বাড়ালে সংক্রমণ অনেকটাই নিয়ন্ত্রণে আনা সম্ভব।</p>
                <h3><a href="/popular">জনপ্রিয় খবর</a></h3>
                <div><a href="/news/1"><img src="https://cdn.risingbd.com/pop1.jpg" />ঝিনাইদহে বিএনপি কর্মীকে মামলা</a></div>
                <h3><a href="/latest">সর্বশেষ</a></h3>
                <div><a href="/news/2"><img src="https://cdn.risingbd.com/lat1.jpg" />আ. লীগ নেতাকে ছাড়াতে গিয়ে বিপাকে</a></div>
                <p>Source: <a href="https://www.risingbd.com/bangladesh/news/673574">https://www.risingbd.com/bangladesh/news/673574</a></p>
                <p>সম্পর্কিত বিষয়:</p>
                <ul>
                    <li><a href="/tag/1">শনাক্ত</a></li>
                    <li><a href="/tag/2">রাজশাহী</a></li>
                </ul>
            </div>
        `;

        const cleaned = cleanArticleDom(clutteredHtml);

        // Real article paragraphs must remain intact (including paragraph AFTER inline Read More!)
        expect(cleaned).toContain('রাজশাহী বিভাগে গত এক বছরে ৮৬ হাজার ১৫ জনের');
        expect(cleaned).toContain('মঙ্গলবার ১ ডিসেম্বর বিশ্ব এইডস দিবস');
        expect(cleaned).toContain('নিয়মিত পরীক্ষা ও সচেতনতা বাড়ালে');

        // Unnecessary elements must all be stripped
        expect(cleaned).not.toContain('প্রকাশিত:');
        expect(cleaned).not.toContain('নিজস্ব প্রতিবেদক || রাইজিংবিডি.কম');
        expect(cleaned).not.toContain('ফাইল ছবি');
        expect(cleaned).not.toContain('news.google.com');
        expect(cleaned).not.toContain('google-news-follow.png');
        expect(cleaned).not.toContain('আরো পড়ুন');
        expect(cleaned).not.toContain('বিষণ্নতা নিয়ে নতুন তথ্য');
        expect(cleaned).not.toContain('জনপ্রিয় খবর');
        expect(cleaned).not.toContain('সর্বশেষ');
        expect(cleaned).not.toContain('Source:');
        expect(cleaned).not.toContain('সম্পর্কিত বিষয়');
        expect(cleaned).not.toContain('href="/tag/1"');
    });

    it('rejects site footer boilerplate and falls back to rendered HTML (JagoNews24 Next.js case)', async () => {
        const footerOnlyShell = `
        <html>
          <body>
            <div id="root">Loading...</div>
            <footer>
              <h3>Jagonews24: বস্তুনিষ্ঠ সংবাদের অনলাইন ঠিকানা</h3>
              <p>জাগোনিউজ২৪ বাংলাদেশের শীর্ষস্থানীয় অনলাইন নিউজ পোর্টাল। রাজনীতি, অর্থনীতি, খেলাধুলা ও বিনোদনসহ দেশ-বিদেশের সর্বশেষ ব্রেকিং নিউজ ও নির্ভরযোগ্য সংবাদের জন্য সাথেই থাকুন জাগোনিউজ২৪-এর।</p>
              <h4>অ্যাপ ডাউনলোড করুন</h4>
              <p>সম্পাদক: কে. এম. জিয়াউল হক</p>
              <p>© ২০২৬ সর্বস্বত্ব সংরক্ষিত | জাগোনিউজ২৪.কম</p>
              <p>একেসি প্রাইভেট লিমিটেডের একটি প্রতিষ্ঠান</p>
            </footer>
          </body>
        </html>`;

        const renderedHtml = `
        <html>
          <head><meta property="og:image" content="https://cdn.jagonews24.com/dru.jpg" /></head>
          <body>
            <div class="dp2-body">
              <p>ঢাকা রিপোর্টার্স ইউনিটির (ডিআরইউ) কার্যনির্বাহী সদস্য নির্বাচিত হয়েছেন জাগো নিউজের জ্যেষ্ঠ প্রতিবেদক নাজমুল।</p>
              <p>রোববার রাজধানীর সেগুনবাগিচায় ডিআরইউ প্রাঙ্গণে দিনব্যাপী উৎসবমুখর পরিবেশে ভোটগ্রহণ অনুষ্ঠিত হয় এবং সন্ধ্যায় ফলাফল ঘোষণা করা হয়।</p>
            </div>
          </body>
        </html>`;

        const extractedPrimary = await extractArticleFromHtml(footerOnlyShell, 'https://www.jagonews24.com/national/news/1185500', 'jago-news');
        expect(extractedPrimary!.best).toBeNull();

        const result = await scrapeArticle('https://www.jagonews24.com/national/news/1185500', 'jago-news', {
            fetcher: async () => footerOnlyShell,
            renderedFetcher: async () => renderedHtml,
        });
        expect(result).toBeTruthy();
        expect(result!.content).toContain('ঢাকা রিপোর্টার্স ইউনিটির');
        expect(result!.content).not.toContain('সর্বস্বত্ব সংরক্ষিত');
        expect(result!.image).toBe('https://cdn.jagonews24.com/dru.jpg');
    });

    it('extracts article body from Next.js App Router self.__next_f.push RSC payloads', async () => {
        const bodyHtml = '<p>সিরাজগঞ্জ শহরে দুর্বৃত্তের ছুরিকাঘাতে এক তরুণ নিহত হয়েছেন বলে জানিয়েছে পুলিশ।</p><p>পরে স্থানীয়রা গুরুতর আহত অবস্থায় তাকে উদ্ধার করে সিরাজগঞ্জ সদর হাসপাতালে নিয়ে গেলে চিকিৎসক মৃত ঘোষণা করেন।</p>';
        const payloadChunk = JSON.stringify(`5:["$","div",null,{"details":${JSON.stringify(bodyHtml)}}]`);
        const rscHtml = `
        <html>
          <head>
            <script>self.__next_f.push([1,${payloadChunk}])</script>
          </head>
          <body><div id="__next"></div></body>
        </html>`;

        const extracted = await extractArticleFromHtml(rscHtml, 'https://www.jagonews24.com/country/news/1185553', 'jago-news');
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.strategy).toBe('embedded-json');
        expect(extracted!.best!.content).toContain('সিরাজগঞ্জ শহরে দুর্বৃত্তের ছুরিকাঘাতে');
    });

    it('hydrates lazy <noscript> images inside <figure> and strips orphaned captions when no photo exists', async () => {
        const para = 'মামলার এজাহারে অভিযোগকারী অভিনেত্রী উল্লেখ করেছেন, দীর্ঘদিন ধরে নানা প্রতিশ্রুতি দিয়ে প্রতারণা করা হয়েছে এবং পরবর্তীতে আইনি পদক্ষেপ নেওয়া হয়েছে। '.repeat(2);
        const html = `
        <html>
          <head>
            <meta property="og:image" content="https://cdn.example.com/lead.jpg" />
          </head>
          <body>
            <article class="article-content">
              <p>${para}</p>
              <figure>
                <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
                <noscript><img src="https://cdn.example.com/real-photo.jpg" alt="Real Photo" /></noscript>
                <figcaption>সঠিক ছবি<br>ছবি: সংগৃহীত</figcaption>
              </figure>
              <figure>
                <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
                <figcaption>মুশফিক আর ফারহান<br>ছবি: ফেসবুক</figcaption>
              </figure>
              <p>${para}</p>
            </article>
          </body>
        </html>`;

        const extracted = await extractArticleFromHtml(html, 'https://example.com/story/1', 'custom-site');
        expect(extracted?.best).toBeTruthy();
        // The <noscript>-backed figure should keep its hydrated photo and caption
        expect(extracted!.best!.contentHtml).toContain('https://cdn.example.com/real-photo.jpg');
        expect(extracted!.best!.contentHtml).toContain('সঠিক ছবি');
        // The imageless figure should be stripped completely so no orphan caption remains
        expect(extracted!.best!.contentHtml).not.toContain('মুশফিক আর ফারহান');
        expect(extracted!.best!.contentHtml).not.toContain('ছবি: ফেসবুক');
    });

    it('cleanArticleDom removes orphaned figure/figcaption and standalone photo credit lines without images', () => {
        const dirty = `
            <figure><figcaption><p>মুশফিক আর ফারহান</p><p>ছবি: ফেসবুক</p></figcaption></figure>
            <div>মুশফিক আর ফারহান</div>
            <div>ছবি: ফেসবুক</div>
            <p>মামলার এজাহারে অভিযোগকারী অভিনেত্রী বিস্তারিত উল্লেখ করেছেন।</p>
        `;
        const cleaned = cleanArticleDom(dirty);
        expect(cleaned).not.toContain('মুশফিক আর ফারহান');
        expect(cleaned).not.toContain('ছবি: ফেসবুক');
        expect(cleaned).toContain('মামলার এজাহারে অভিযোগকারী অভিনেত্রী');
    });

    it('prefers target article over longer unrelated relatedNews inside __NEXT_DATA__', async () => {
        const targetBody = '<p>বগুড়ায় সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে এক নারী শ্রমিকের মর্মান্তিক মৃত্যু হয়েছে। স্থানীয়রা তাকে উদ্ধার করে হাসপাতালে নিয়ে গেলে চিকিৎসক মৃত ঘোষণা করেন। পুলিশ ঘটনাস্থল পরিদর্শন করেছে এবং এ ঘটনায় অপমৃত্যুর মামলা দায়েরের প্রক্রিয়া চলছে।</p>';
        const unrelatedLongerBody = '<p>পিলখানা হত্যাকাণ্ডের দ্রুত বিচারের দাবিতে বগুড়ায় মানববন্ধন অনুষ্ঠিত হয়েছে। পিলখানায় বিডিআর হত্যাকাণ্ডের সুষ্ঠু, নিরপেক্ষ ও দ্রুত বিচারের দাবিতে বিভিন্ন সংগঠনের নেতাকর্মীরা বক্তব্য রাখেন। তারা বলেন, দীর্ঘদিন পার হলেও প্রকৃত দোষীদের শাস্তি নিশ্চিত হয়নি। মানববন্ধনে অংশগ্রহণকারীরা অবিলম্বে তদন্ত প্রতিবেদন প্রকাশ ও দোষীদের দৃষ্টান্তমূলক শাস্তির দাবি জানান এবং পরবর্তী কর্মসূচি ঘোষণা করেন।</p>'.repeat(2);
        const nextData = {
            props: {
                pageProps: {
                    newsDetails: {
                        title: 'সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু',
                        details: targetBody,
                    },
                    relatedNews: [
                        {
                            title: 'পিলখানা হত্যাকাণ্ডের দ্রুত বিচারের দাবিতে বগুড়ায় মানববন্ধন',
                            details: unrelatedLongerBody,
                        },
                    ],
                },
            },
        };
        const html = `
            <html>
              <head>
                <title>সরিষা ভাঙানোর মেশিনের ফিতায় জড়িয়ে নারী শ্রমিকের মৃত্যু | কালের কণ্ঠ</title>
                <meta property="article:published_time" content="2026-12-03T06:30:00+06:00" />
              </head>
              <body>
                <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script>
              </body>
            </html>
        `;

        const extracted = await extractArticleFromHtml(html, 'https://www.kalerkantho.com/online/country-news/2026/12/03/99111', 'kaler-kantho');
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.content).toContain('সরিষা ভাঙানোর মেশিনের');
        expect(extracted!.best!.content).not.toContain('পিলখানা হত্যাকাণ্ডের');
        expect(extracted!.best!.publishedTime).toBe('2026-12-03T06:30:00+06:00');
    });

    it('prefers the shorter title-matching article over a longer infinite-scroll next article on Kaler Kantho', async () => {
        const expectedTitle = 'রোহিঙ্গা সংকট ও জলবায়ু পরিবর্তন মোকাবেলায় বাংলাদেশের পাশে থাকার আশ্বাস';
        const realBody =
            '<p>রাষ্ট্রপতির সঙ্গে কানাডার গভর্নর জেনারেলের বৈঠকে রোহিঙ্গা সংকট ও জলবায়ু পরিবর্তন মোকাবেলায় বাংলাদেশের পাশে থাকার আশ্বাস দেওয়া হয়েছে।</p>' +
            '<p>বৈঠকে রোহিঙ্গা প্রত্যাবাসন এবং জলবায়ু ঝুঁকি কমাতে দ্বিপাক্ষিক সহযোগিতা জোরদারের বিষয়ে আলোচনা হয়।</p>';
        const longerUnrelatedBody =
            '<h2>এবার শতভাগ বাড়ছে বিচার বিভাগীয় কর্মকর্তাদের বেতন</h2>' +
            '<p>সরকারি কর্মকর্তা-কর্মচারী ও সশস্ত্র বাহিনীর পর এবার বিচার বিভাগীয় কর্মকর্তাদের বেতন বাড়ানোর সিদ্ধান্ত নিয়েছে সরকার। বাংলাদেশ জুডিশিয়াল সার্ভিসের জেলা ও দায়রা জজ বা সমপর্যায়ের বিচারকেরা ওই পদে পাঁচ বছর চাকরি পূর্ণ করলে নির্ধারিত মূল বেতন পাবেন ১ লাখ ৫৬ হাজার টাকা।</p>'.repeat(8);

        const html = `
            <html>
              <head>
                <title>${expectedTitle} | কালের কণ্ঠ</title>
              </head>
              <body>
                <main>
                  <article class="newsArticle">
                    <h1>${expectedTitle}</h1>
                    ${realBody}
                  </article>
                  <article class="newsArticle">
                    ${longerUnrelatedBody}
                  </article>
                </main>
              </body>
            </html>
        `;

        const extracted = await extractArticleFromHtml(
            html,
            'https://www.kalerkantho.com/online/national/2026/12/07/99222',
            'kaler-kantho',
            { expectedTitle }
        );
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.content).toContain('রোহিঙ্গা সংকট');
        expect(extracted!.best!.content).not.toContain('বিচার বিভাগীয় কর্মকর্তাদের বেতন');
    });

    it('rejects a static page containing only an unrelated body even when <title> matches and falls back to rendered HTML', async () => {
        const expectedTitle = 'রোহিঙ্গা সংকট ও জলবায়ু পরিবর্তন মোকাবেলায় বাংলাদেশের পাশে থাকার আশ্বাস';
        const mismatchedStaticHtml = `
            <html>
              <head><title>${expectedTitle} | কালের কণ্ঠ</title></head>
              <body>
                <article class="newsArticle">
                  <p>রাষ্ট্রপতির সঙ্গে কানাডার গভর্নর জেনারেলের বৈঠক</p>
                  <h2>এবার শতভাগ বাড়ছে বিচার বিভাগীয় কর্মকর্তাদের বেতন</h2>
                  <p>সরকারি কর্মকর্তা-কর্মচারী ও সশস্ত্র বাহিনীর পর এবার বিচার বিভাগীয় কর্মকর্তাদের বেতন বাড়ানোর সিদ্ধান্ত নিয়েছে সরকার। বাংলাদেশ জুডিশিয়াল সার্ভিসের জেলা ও দায়রা জজ বা সমপর্যায়ের বিচারকেরা ওই পদে পাঁচ বছর চাকরি পূর্ণ করলে নির্ধারিত মূল বেতন পাবেন ১ লাখ ৫৬ হাজার টাকা।</p>
                  <p>এ ছাড়া বিচারকদের সব গ্রেডের প্রারম্ভিক মূল বেতন ১০০ শতাংশ বাড়ানোর সিদ্ধান্ত হয়েছে বলে আইন মন্ত্রণালয় জানিয়েছে।</p>
                </article>
              </body>
            </html>
        `;
        const renderedMatchingHtml = `
            <html>
              <head><title>${expectedTitle} | কালের কণ্ঠ</title></head>
              <body>
                <article class="newsArticle">
                  <h1>${expectedTitle}</h1>
                  <p>রোহিঙ্গা সংকট ও জলবায়ু পরিবর্তন মোকাবেলায় বাংলাদেশের পাশে থাকার আশ্বাস দিয়েছেন কানাডার গভর্নর জেনারেল।</p>
                  <p>বঙ্গভবনে রাষ্ট্রপতির সঙ্গে বৈঠকে রোহিঙ্গা প্রত্যাবাসন ও জলবায়ু পরিবর্তন মোকাবেলায় যৌথ উদ্যোগের ওপর গুরুত্বারোপ করা হয়।</p>
                </article>
              </body>
            </html>
        `;

        const result = await scrapeArticle(
            'https://www.kalerkantho.com/online/national/2026/12/07/99223',
            'kaler-kantho',
            {
                expectedTitle,
                fetcher: async () => mismatchedStaticHtml,
                renderedFetcher: async () => renderedMatchingHtml,
            }
        );

        expect(result).toBeTruthy();
        expect(result!.content).toContain('রোহিঙ্গা সংকট');
        expect(result!.content).not.toContain('বিচার বিভাগীয় কর্মকর্তাদের বেতন');
    });

    it('preserves Bengali slash pairs, mid-article emails, and words like প্রকাশ/আপডেট in postProcessContent', () => {
        const jagoHtml =
            '<p>ঢাকা/চট্টগ্রাম রুটে ছাত্র/ছাত্রী ও ব্যাংক/বীমা কর্মীদের উপস্থিতি প্রকাশ করেছেন কর্মকর্তারা।</p>' +
            '<p>অভিযোগ পাঠাতে info@example.gov.bd ঠিকানায় যোগাযোগ করুন।</p>' +
            '<p>আপডেট কার্যক্রম শেষে ফলাফল জানানো হবে।</p>' +
            '<p>প্রকাশ: ১২:৩০, ২২ ডিসেম্বর ২০২৬</p>' +
            '<p>বিস্তারিত তথ্য শীঘ্রই আসছে। এসএনআর/এএসএম</p>';

        const processed = postProcessContent(jagoHtml, 'jago-news');
        expect(processed).toContain('ঢাকা/চট্টগ্রাম');
        expect(processed).toContain('ছাত্র/ছাত্রী');
        expect(processed).toContain('ব্যাংক/বীমা');
        expect(processed).toContain('প্রকাশ করেছেন');
        expect(processed).toContain('আপডেট কার্যক্রম');
        expect(processed).toContain('info@example.gov.bd');
        expect(processed).not.toContain('প্রকাশ: ১২:৩০');
        expect(processed).not.toContain('এসএনআর/এএসএম');
    });

    it('does not delete the first inline image on the same CDN as the lead image', async () => {
        const para = 'দেশের অর্থনীতি ও বাণিজ্য খাতে নতুন সম্ভাবনার সৃষ্টি হয়েছে বলে বিশ্লেষকরা মত দিয়েছেন। '.repeat(4);
        const html = `
        <html>
          <head>
            <meta property="og:image" content="https://cdn.prothomalo.com/prothomalo-bangla/2026-12/lead-hero-111111.jpg" />
          </head>
          <body>
            <article class="story-content">
              <p>${para}</p>
              <figure>
                <img src="https://cdn.prothomalo.com/prothomalo-bangla/2026-12/inline-photo-222222.jpg" alt="Inline photo" />
                <figcaption>ভিন্ন একটি ছবি</figcaption>
              </figure>
              <p>${para}</p>
            </article>
          </body>
        </html>`;

        const extracted = await extractArticleFromHtml(html, 'https://www.prothomalo.com/business/test', 'prothom-alo');
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.contentHtml).toContain('inline-photo-222222.jpg');
    });

    it('keeps Quintype story-elements grouped per story instead of concatenating unrelated stories', async () => {
        const expectedTitle = 'ঢাকায় মেট্রোরেলের নতুন সময়সূচি ঘোষণা';
        const targetText = 'ঢাকায় মেট্রোরেলের নতুন সময়সূচি ঘোষণা করেছে কর্তৃপক্ষ। সকাল থেকে রাত পর্যন্ত প্রতি আট মিনিট পরপর ট্রেন চলাচল করবে বলে জানানো হয়েছে এবং যাত্রীদের সুবিধা বাড়াতে অতিরিক্ত কোচ যুক্ত করার পরিকল্পনা নেওয়া হয়েছে।';
        const unrelatedText = 'সিলেটে চা বাগানের শ্রমিকদের মজুরি বৃদ্ধি নিয়ে দীর্ঘদিন ধরে আলোচনা চলছে এবং নতুন প্রস্তাবনা পেশ করা হয়েছে। বাগান মালিকদের সঙ্গে বৈঠকে একাধিক শর্ত তুলে ধরা হয়েছে এবং আগামী সপ্তাহে চূড়ান্ত সিদ্ধান্ত আসতে পারে।';
        const nextData = {
            props: {
                pageProps: {
                    story: {
                        headline: expectedTitle,
                        'story-elements': [{ type: 'text', text: `<p>${targetText}</p>` }],
                    },
                    otherCard: {
                        headline: 'সিলেটে চা শ্রমিকদের মজুরি বৃদ্ধি',
                        'story-elements': [{ type: 'text', text: `<p>${unrelatedText}</p>` }],
                    },
                },
            },
        };
        const html = `<html><head><title>${expectedTitle}</title><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></head><body></body></html>`;

        const extracted = await extractArticleFromHtml(html, 'https://www.prothomalo.com/bangladesh/metro', 'prothom-alo', { expectedTitle });
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.content).toContain('মেট্রোরেলের নতুন সময়সূচি');
        expect(extracted!.best!.content).not.toContain('চা বাগানের শ্রমিকদের');
    });

    it('prefers title-relevant Nuxt payload chunk and escapes plain text HTML', async () => {
        const expectedTitle = 'পদ্মা সেতুতে নতুন টোল আদায় ব্যবস্থা চালু';
        const matchingChunk = 'পদ্মা সেতুতে নতুন টোল আদায় ব্যবস্থা চালু করা হয়েছে আজ সকাল থেকে। যানবাহন চালকরা এখন দ্রুত ও সহজে স্বয়ংক্রিয় পদ্ধতিতে টোল পরিশোধ করতে পারবেন বলে কর্তৃপক্ষ জানিয়েছে এবং এতে সেতু এলাকায় যানজট অনেকটাই কমবে।';
        const unrelatedLonger = 'কক্সবাজার সমুদ্র সৈকতে পর্যটকদের ভিড় বেড়েছে এবং হোটেল-মোটেলগুলোতে বুকিং সম্পূর্ণ হয়েছে। '.repeat(4);
        const jsonPayload = JSON.stringify([unrelatedLonger, matchingChunk]).replace(/<\/script>/gi, '<\\/script>');
        const html = `<html><head><title>${expectedTitle}</title></head><body><div id="__nuxt"></div><script id="__NUXT_DATA__" type="application/json">${jsonPayload}</script></body></html>`;

        const extracted = await extractArticleFromHtml(html, 'https://nuxt.example.com/padma', null, { expectedTitle });
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.strategy).toBe('nuxt-remix');
        expect(extracted!.best!.content).toContain('পদ্মা সেতুতে নতুন টোল');
        expect(extracted!.best!.content).not.toContain('কক্সবাজার সমুদ্র সৈকতে');
    });

    it('does not double-escape HTML entities in JSON-LD articleBody', async () => {
        const body = 'তিনি বলেন, &quot;দেশের অর্থনীতি শক্তিশালী হচ্ছে&quot; এবং রপ্তানি আয় বেড়েছে। এটি আমাদের জন্য একটি বড় সাফল্য এবং আগামী দিনে আরও অগ্রগতি আশা করা হচ্ছে।';
        const jsonLd = JSON.stringify({ '@type': 'NewsArticle', headline: 'অর্থনীতি আপডেট', articleBody: body });
        const html = `<html><head><script type="application/ld+json">${jsonLd}</script></head><body></body></html>`;

        const extracted = await extractArticleFromHtml(html, 'https://ld.example.com/eco');
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.contentHtml).not.toContain('&amp;quot;');
        expect(extracted!.best!.content).toContain('"দেশের অর্থনীতি শক্তিশালী হচ্ছে"');
    });

    it('ignores generic preferredSelector=main and extracts only the matching Kaler Kantho news-details-content article', async () => {
        const expectedTitle = 'গুলিস্তানে ফ্লাইওভার থেকে ককটেল নিক্ষেপ, বিস্ফোরণে আহত ১';
        const matchingArticle =
            'রাজধানীর গুলিস্তানে ফ্লাইওভার থেকে দুর্বৃত্তদের ককটেল নিক্ষেপের ঘটনায় বিস্ফোরণে আহত হয়েছেন ১ জন পথচারী। আহত ব্যক্তিকে ঢাকা মেডিকেল কলেজ হাসপাতালে ভর্তি করা হয়েছে এবং পুলিশ ঘটনাস্থল পরিদর্শন করেছে।';
        const unrelated1 =
            'চলতি বছর বিদেশ থেকে পাঁচ হাজারের বেশি প্রবাসী কর্মীর মরদেহ দেশে এসেছে। রিফিউজি অ্যান্ড মাইগ্রেটরি মুভমেন্টস রিসার্চ ইউনিট রামরুর বার্ষিক প্রতিবেদনে এ তথ্য উঠে এসেছে। ' +
            'বিএমইটির একটি প্ল্যাটফর্মের বরাতে রামরু বলেছে, ২০ ডিসেম্বর পর্যন্ত এ সংখ্যা প্রায় দুই লাখ ৪২ হাজার ৮৬০। ';
        const unrelated2 =
            'রাজবাড়ীর গোয়ালন্দের দৌলতদিয়া ঘাটে ফেরিতে উঠতে গিয়ে নিয়ন্ত্রণ হারিয়ে পন্টুন থেকে পদ্মায় পড়ে গেছে মালবোঝাই একটি ট্রাকের সামনের অংশ। এতে হতাহতের কোনো খবর পাওয়া যায়নি। ';
        const unrelated3 =
            'ঢাকার দক্ষিণ কেরানীগঞ্জের শুভাঢ্যা ইউনিয়নে জাল দলিল করে জমি দখলের অভিযোগ উঠেছে। পুলিশ এ বিষয়ে তদন্ত করছে বলে জানিয়েছে। ';

        const html = `
            <html>
              <head><title>${expectedTitle} | কালের কণ্ঠ</title></head>
              <body>
                <main>
                  <article class="Vu_sVW_detailsBody news-details-content">
                    <div class="Vu_sVW_moreAtticle"><p>${unrelated1.repeat(4)}</p></div>
                  </article>
                  <article class="Vu_sVW_detailsBody news-details-content">
                    <div class="Vu_sVW_moreAtticle"><p>${unrelated2.repeat(4)}</p></div>
                  </article>
                  <article class="Vu_sVW_detailsBody news-details-content">
                    <div class="Vu_sVW_moreAtticle"><p>${matchingArticle}</p></div>
                  </article>
                  <article class="Vu_sVW_detailsBody news-details-content">
                    <div class="Vu_sVW_moreAtticle"><p>${unrelated3.repeat(3)}</p></div>
                  </article>
                </main>
              </body>
            </html>
        `;

        const extracted = await extractArticleFromHtml(
            html,
            'https://www.kalerkantho.com/online/dhaka/2026/12/24/1784314',
            'kaler-kantho',
            { expectedTitle, preferredSelector: 'main' }
        );

        expect(isGenericContainerSelector('main')).toBe(true);
        expect(isGenericContainerSelector('article')).toBe(true);
        expect(isGenericContainerSelector('.news-details-content')).toBe(false);
        expect(extracted?.best).toBeTruthy();
        expect(extracted!.best!.content).toContain('গুলিস্তানে ফ্লাইওভার');
        expect(extracted!.best!.content).not.toContain('প্রবাসী কর্মীর মরদেহ');
        expect(extracted!.best!.content).not.toContain('দৌলতদিয়া ঘাটে');
        expect(hasMultipleArticleBlocks(extracted!.best!.contentHtml)).toBe(false);
    });

    it('rejects a multi-article wrapper whose 4 unrelated stories only scatter generic headline words', async () => {
        const expectedTitle = 'দুই নারীকে ধর্ষণচেষ্টার অভিযোগ, পুলিশ সদস্যদের বিরুদ্ধে তদন্ত কমিটি';
        const story1 = 'রাজবাড়ীর গোয়ালন্দের দৌলতদিয়া ঘাটে ফেরিতে উঠতে গিয়ে পদ্মায় পড়ে গেছে মালবোঝাই একটি ট্রাক। '.repeat(6);
        const story2 = 'জাল দলিল করে জমি দখলের অভিযোগ উঠেছে এক প্রভাবশালী ব্যক্তির বিরুদ্ধে। '.repeat(8);
        const story3 = 'হাটহাজারীতে কৃষকের কাটা ধানের পালায় আগুন দিয়েছে দুর্বৃত্তরা এবং ক্ষয়ক্ষতির তদন্ত চলছে। '.repeat(6);
        const story4 = 'সিলেটের কদমতলী বাস টার্মিনালে দুটি বাসে অগ্নিসংযোগের ঘটনায় পুলিশ সদস্যরা ঘটনাস্থল পরিদর্শন করেছেন। '.repeat(6);

        const html = `
            <html>
              <head><title>${expectedTitle} | কালের কণ্ঠ</title></head>
              <body>
                <main>
                  <section class="py-4 bg-white">
                    <article class="Vu_sVW_detailsBody news-details-content"><p>${story1}</p></article>
                    <article class="Vu_sVW_detailsBody news-details-content"><p>${story2}</p></article>
                    <article class="Vu_sVW_detailsBody news-details-content"><p>${story3}</p></article>
                    <article class="Vu_sVW_detailsBody news-details-content"><p>${story4}</p></article>
                  </section>
                </main>
              </body>
            </html>
        `;

        expect(hasMultipleArticleBlocks(html)).toBe(true);
        const extracted = await extractArticleFromHtml(
            html,
            'https://www.kalerkantho.com/online/country-news/2026/12/24/1784311',
            'kaler-kantho',
            { expectedTitle, preferredSelector: 'main' }
        );

        expect(extracted?.best).toBeNull();
    });

    it('counts nested element sharing article + news-details-content as a single article block', () => {
        const single = `<article class="Vu_sVW_detailsBody news-details-content"><p>${'একটি সম্পূর্ণ সংবাদের বিস্তারিত বিবরণ এখানে দেওয়া হয়েছে যা যথেষ্ট দীর্ঘ। '.repeat(4)}</p></article>`;
        expect(hasMultipleArticleBlocks(single)).toBe(false);
    });
});

describe('imageScraper enhanced extraction', () => {
    it('extracts relative og:image and falls back to JSON-LD and srcset', () => {
        const html1 = '<html><head><meta property="og:image" content="/assets/pic.jpg"></head><body></body></html>';
        expect(extractImageFromHtml(html1, 'https://portal.bd/news/1')).toBe('https://portal.bd/assets/pic.jpg');

        const html2 = `<html><head><script type="application/ld+json">{"@type":"NewsArticle","image":{"url":"/ld/photo.webp"}}</script></head><body></body></html>`;
        expect(extractImageFromHtml(html2, 'https://portal.bd/news/2')).toBe('https://portal.bd/ld/photo.webp');
    });

    it('skips tiny avatar/icon images when falling back to article DOM images', () => {
        const html = `
        <html><body>
          <article>
            <img src="/uploads/author-avatar.jpg" width="48" height="48" />
            <img src="/uploads/real-hero-photo.jpg" width="800" height="450" />
          </article>
        </body></html>`;
        expect(extractImageFromHtml(html, 'https://portal.bd/news/3')).toBe('https://portal.bd/uploads/real-hero-photo.jpg');
    });
});
