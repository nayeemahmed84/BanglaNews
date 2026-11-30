// Robust multi-strategy article scraper service
// Extracts full article content from Bangladeshi and international news portals using:
// 1. Resilient fetching (Tauri native HTTP + validated multi-proxy racing + AMP fallback)
// 2. Multi-strategy extraction with candidate scoring:
//    - JSON-LD (NewsArticle / Article / @graph)
//    - Embedded SPA state (__NEXT_DATA__ / Quintype story-elements)
//    - Site-specific selectors (matched by sourceId or hostname)
//    - Mozilla Readability (with lazy-image hydration & URL resolution)
//    - Density-based heuristic container & paragraph cluster extractor

import {
    fetchResilientText,
    isValidHtmlPayload,
    resolveUrl,
    extractBestImgSrc,
    isLikelyJunkImageUrl,
    normalizeDomUrlsAndImages,
    pickBestSrcsetUrl,
} from './scraperHttp';

const inFlightScrapes = new Map();

// Site-specific selectors keyed by sourceId
const CONTENT_SELECTORS = {
    'jago-news': ['.content-details', '.news-content', '.article-content', '.news-details'],
    'risingbd': ['.article-content', '.news-details', '.content-body', '.details-body'],
    'prothom-alo': ['.story-content', '.story-element-text', '.storyPageMetaData-m__story-content', 'article', '.content'],
    'bdnews24': ['.details-brief', '.article-content', '.print-only', '.custombody', '.story-body'],
    'somoy-tv': ['.news-details', '.news-content', '.article-body', '.content'],
    'ntv': ['.news-details', '.section-content', '.article-content', '.content'],
    'channel-i': ['.content-inner', '.entry-content', '.news-details', '.article-content'],
    'daily-star': ['.pb-20.clearfix', '.article-content', '.story-content', '.node-content', '.detailed-content'],
    'bbc-bangla': ['[data-testid="main-content"]', 'main[role="main"]', 'article', 'main', '.bbc-news-article'],
};

// Hostname-based selectors so custom user-added news sites also get accurate extraction
const HOSTNAME_SELECTORS = {
    'jagonews24.com': CONTENT_SELECTORS['jago-news'],
    'risingbd.com': CONTENT_SELECTORS['risingbd'],
    'prothomalo.com': CONTENT_SELECTORS['prothom-alo'],
    'bdnews24.com': CONTENT_SELECTORS['bdnews24'],
    'somoynews.tv': CONTENT_SELECTORS['somoy-tv'],
    'ntvbd.com': CONTENT_SELECTORS['ntv'],
    'channelionline.com': CONTENT_SELECTORS['channel-i'],
    'thedailystar.net': CONTENT_SELECTORS['daily-star'],
    'bbc.com': CONTENT_SELECTORS['bbc-bangla'],
    'bbc.co.uk': CONTENT_SELECTORS['bbc-bangla'],
    'kalerkantho.com': ['.newsArticle', '.some-class-name2', '.article-content', '.details-text'],
    'jugantor.com': ['#myText', '.dtl_content_section', '.news-details', '.article-content'],
    'ittefaq.com.bd': ['.jw_article_body', '.content_detail_inner', '.article-body', '.news-details'],
    'samakal.com': ['.dNewsDesc', '.description', '.news-details', '.article-content'],
    'banglatribune.com': ['.jw_article_body', '.content_detail_inner', '.detail_article', '.article-content'],
    'dhakapost.com': ['.news-details', '.details-body', '.article-content'],
    'dhakatribune.com': ['.jw_article_body', '.content_detail_inner', '.article-content'],
    'banglanews24.com': ['article', '.article-content', '.news-details'],
    'tbsnews.net': ['.section-content', '.article-body', '.node-content'],
    'newagebd.net': ['.post-content', '.article-content', '.news-details'],
    'thefinancialexpress.com.bd': ['.article-content', '.post-content', 'article'],
    'bonikbarta.net': ['.news-details', '.article-content', '.details-body'],
    'mzamin.com': ['.details-text', '.news-details', '.article-content'],
    'dailyinqilab.com': ['.description', '.news-details', '.article-content'],
    'dailynayadiganta.com': ['.news-content', '.news-details', '.article-content'],
    'deshrupantor.com': ['.news-details', '.details-content', '.article-content'],
    'kalbela.com': ['.dtl_content_block', '.news-details', '.article-content'],
    'jamuna.tv': ['.entry-content', '.news-details', '.article-content'],
    'independent24.com': ['.news-details', '.article-content', 'article'],
    'rtvonline.com': ['.dtl_content_block', '.news-details', '.article-content'],
    'aljazeera.com': ['.wysiwyg--all-content', '.wysiwyg', 'article'],
    'theguardian.com': ['.article-body-commercial-selector', '#maincontent', 'article'],
    'reuters.com': ['[data-testid="ArticleBody"]', 'article'],
    'apnews.com': ['.RichTextStoryBody', '.Article', 'article'],
    'dw.com': ['.longText', '.rich-text', 'article'],
};

const GENERIC_SELECTORS = [
    '[itemprop="articleBody"]',
    '.article-body',
    '.article-content',
    '.news-content',
    '.story-content',
    '.post-content',
    '.entry-content',
    '.content-body',
    '.news-details',
    '.details-body',
    '.story-body',
    '.main-content',
    'article',
    'main',
];

// Safe junk selectors (avoids overly broad rules like `section[aria-labelledby]` that can strip real articles)
const JUNK_SELECTORS = [
    'script', 'style', 'nav', 'footer', 'aside', 'noscript', 'iframe', 'form', 'button',
    '.sidebar', '.advertisement', '.ad', '.ads', '.ad-container', '.ad-wrapper',
    '.social-share', '.share-buttons', '.share-box',
    '.related-news', '.related-articles', '.more-news', '.most-read',
    '.comments', '.comment-section', '#disqus_thread', '.author-bio',
    '.breadcrumb', '.breadcrumbs', '.navigation', '.menu', '.navbar',
    '.tags', '.tags-list', '.tag-list', '.post-tags',
    '.print-btn', '.share-btn', '.adsbygoogle', '.google-ads',
    '.outbrain', '.taboola', '.recs-panel',
    '.stay-connected', '.newsletter-box', '.poll-box',
    '[role="complementary"]', '[role="navigation"]',
    '.bbc-related-content', '.bbc-social-share',
    '[data-testid="social-share"]', '[data-testid="related-topics-list"]',
    '[aria-labelledby="most-read-heading"]', '[data-component="advertisement"]',
    '[data-testid="recommendations"]', '[data-testid="top-stories"]',
    '[data-testid="related-content"]',
    '.bbc-1n76fdf', '.bbc-11l352c', '.bbc-1j6im9u', '.css-19g7urm',
    '.code-block', '.jeg_ad', '.jeg_ad_section', '.ai-track',
    '.jeg_sidebar', '.widget_media_image',
    '.jeg_share_top_container', '.jeg_share_bottom_container',
    '.jeg_post_tags', '.jeg_prevnext_post', '.jeg_related_post',
    '.jeg_autonext_container', '#jnews_audio_player', '.jeg_breadcrumbs',
    '.well.well-sm',
];

const escapeHtml = (str) =>
    String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

const stripTags = (html) =>
    String(html || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const getSelectorsForRequest = (url, sourceId) => {
    const selectors = [];
    if (sourceId && CONTENT_SELECTORS[sourceId]) {
        selectors.push(...CONTENT_SELECTORS[sourceId]);
    }
    if (url) {
        try {
            const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
            for (const [domain, domainSelectors] of Object.entries(HOSTNAME_SELECTORS)) {
                if (host === domain || host.endsWith(`.${domain}`)) {
                    selectors.push(...domainSelectors);
                }
            }
        } catch {
            // ignore invalid URL
        }
    }
    selectors.push(...GENERIC_SELECTORS);
    return Array.from(new Set(selectors));
};

// Clean content from common Bengali noise and specific clutter
export const postProcessContent = (html, sourceId) => {
    if (!html) return '';

    const noisePatterns = [
        /সংশ্লিষ্ট খবর:?.*?[\n\r]/gi,
        /আরও পড়ুন:?.*?[\n\r]/gi,
        /বিজ্ঞাপন:?.*?[\n\r]/gi,
        /ভিডিওটি দেখতে এখানে ক্লিক করুন/gi,
        /Subscribe to our channel/gi,
        /©.*?All Rights Reserved/gi,
        /বিবিসি নিউজ, বাংলা/gi,
        /এই বিষয়ে আরও পড়ুন/gi,
        /এই খবরটি শেয়ার করুন/gi,
        /আমাদের ইউটিউব চ্যানেল সাবস্ক্রাইব করুন/gi,
        /কম ডেটা ব্যবহার করতে শুধু টেক্সট পড়ুন/gi,
        /Skip সর্বাধিক পঠিত and continue reading[\s\S]*?End of সর্বাধিক পঠিত/gi,
        /Skip সর্বাধিক পঠিত and continue reading/gi,
        /End of সর্বাধিক পঠিত/gi,
        /সর্বাধিক পঠিত/gi,
        /স্কিপ করুন বিবিসি বাংলার হোয়াটসঅ্যাপ চ্যানেল পড়ুন/gi,
        /বিবিসি বাংলায় আরো পড়তে পারেন:?/gi,
        /আরো পড়ুন:?/gi,
        /বিবিসি বাংলার অন্যান্য খবর:?/gi,
        /প্রকাশ:?\s*[০-৯\-/:\s]+/gi,
        /আপডেট:?\s*[০-৯\-/:\s]+/gi,
        /Published:?\s*[0-9\-/:\s]+/gi,
        /Updated:?\s*[0-9\-/:\s]+/gi,
    ];

    let clean = html;

    // JagoNews-specific trailing reporter initials and recruitment footer
    if (sourceId === 'jago-news') {
        const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i;
        const recruitmentRegex = /পাঠকপ্রিয় অনলাইন নিউজ পোর্টাল জাগোনিউজ২৪\.কমে লিখতে পারেন আপনিও।/i;

        let trimIndex = -1;
        const emailMatch = clean.match(emailRegex);
        if (emailMatch) trimIndex = emailMatch.index;

        const recruitmentMatch = clean.match(recruitmentRegex);
        if (recruitmentMatch && (trimIndex === -1 || recruitmentMatch.index < trimIndex)) {
            trimIndex = recruitmentMatch.index;
        }

        if (trimIndex !== -1) {
            clean = clean.substring(0, trimIndex);
        }

        // Remove JagoNews reporter/editor initial pairs like এসএনআর/এএসএম
        clean = clean.replace(/[\u0980-\u09FF]+\s*\/\s*[\u0980-\u09FF]+/g, '');
    }

    for (const pattern of noisePatterns) {
        clean = clean.replace(pattern, '');
    }

    return clean.trim();
};

// Extract rich page metadata (lead image, title, byline, publishedTime, ampUrl)
const extractPageMetadata = (doc, baseUrl) => {
    const getMeta = (selectors) => {
        for (const selector of selectors) {
            const el = doc.querySelector(selector);
            const content = el?.getAttribute('content') || el?.getAttribute('href') || el?.textContent;
            if (content && content.trim()) return content.trim();
        }
        return null;
    };

    const title = getMeta([
        'meta[property="og:title"]',
        'meta[name="twitter:title"]',
        'h1',
        'title',
    ]);

    const byline = getMeta([
        'meta[name="author"]',
        'meta[property="article:author"]',
        '[rel="author"]',
        '.author-name',
        '.byline',
    ]);

    const publishedTime = getMeta([
        'meta[property="article:published_time"]',
        'meta[name="pubdate"]',
        'meta[name="publish-date"]',
        'time[datetime]',
    ]);

    const ampHref = doc.querySelector('link[rel="amphtml"]')?.getAttribute('href');
    const ampUrl = ampHref ? resolveUrl(ampHref, baseUrl) : null;

    // Lead image extraction in priority order
    let leadImage = null;
    const metaImageSelectors = [
        'meta[property="og:image:secure_url"]',
        'meta[property="og:image"]',
        'meta[name="og:image"]',
        'meta[name="twitter:image:src"]',
        'meta[name="twitter:image"]',
        'meta[property="twitter:image"]',
        'link[rel="image_src"]',
        'meta[itemprop="image"]',
    ];

    for (const selector of metaImageSelectors) {
        const el = doc.querySelector(selector);
        const raw = el?.getAttribute('content') || el?.getAttribute('href');
        const resolved = resolveUrl(raw, baseUrl);
        if (resolved && !isLikelyJunkImageUrl(resolved)) {
            leadImage = resolved;
            break;
        }
    }

    if (!leadImage) {
        const domImageSelectors = [
            '.featured-image img', '.featured_image img',
            '.article-image img', '.article_image img',
            '.jeg_featured_img img', '.news-image img', '.news_image img',
            '.post-thumbnail img', '.main-image img', '.hero-image img',
            '.cover-image img', 'article figure img', 'article img', 'main img', 'figure img',
        ];
        for (const selector of domImageSelectors) {
            const img = doc.querySelector(selector);
            const src = extractBestImgSrc(img, baseUrl);
            if (src) {
                leadImage = src;
                break;
            }
        }
    }

    if (!leadImage) {
        const bgContainers = doc.querySelectorAll('.featured-image, .article-image, .news-image, .hero-image, .cover-image');
        for (const el of bgContainers) {
            const bg = el.style?.backgroundImage || el.getAttribute('style') || '';
            const match = bg.match(/url\(['"]?([^'")]+)['"]?\)/i);
            const resolved = match ? resolveUrl(match[1], baseUrl) : null;
            if (resolved && !isLikelyJunkImageUrl(resolved)) {
                leadImage = resolved;
                break;
            }
        }
    }

    if (!leadImage) {
        const firstPicture = doc.querySelector('picture');
        if (firstPicture) {
            const img = firstPicture.querySelector('img');
            leadImage = extractBestImgSrc(img, baseUrl);
            if (!leadImage) {
                const source = firstPicture.querySelector('source[srcset], source[data-srcset]');
                const best = pickBestSrcsetUrl(source?.getAttribute('data-srcset') || source?.getAttribute('srcset'), baseUrl);
                if (best && !isLikelyJunkImageUrl(best)) leadImage = best;
            }
        }
    }

    return { title, byline, publishedTime, ampUrl, leadImage };
};

// Strategy 1: JSON-LD NewsArticle / Article extraction
export const extractJsonLdArticleBody = (html, baseUrl = null) => {
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
        let best = null;

        for (const script of scripts) {
            try {
                const raw = script.textContent?.trim();
                if (!raw) continue;
                const parsed = JSON.parse(raw);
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

                    if (typeof node.articleBody === 'string' && node.articleBody.trim().length > 100) {
                        const body = node.articleBody.trim();
                        if (!best || body.length > best.content.length) {
                            const paragraphs = body
                                .split(/\n+/)
                                .map((p) => p.trim())
                                .filter(Boolean)
                                .map((p) => `<p>${escapeHtml(p)}</p>`)
                                .join('');

                            const rawImg =
                                typeof node.image === 'string'
                                    ? node.image
                                    : Array.isArray(node.image)
                                        ? (typeof node.image[0] === 'string' ? node.image[0] : node.image[0]?.url)
                                        : node.image?.url || null;
                            const resolvedImg = resolveUrl(rawImg, baseUrl);

                            const author =
                                typeof node.author === 'string'
                                    ? node.author
                                    : Array.isArray(node.author)
                                        ? node.author.map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean).join(', ')
                                        : node.author?.name || null;

                            best = {
                                strategy: 'json-ld',
                                content: body,
                                contentHtml: paragraphs,
                                image: resolvedImg && !isLikelyJunkImageUrl(resolvedImg) ? resolvedImg : null,
                                title: node.headline || node.name || null,
                                byline: author,
                            };
                        }
                    }
                }
            } catch {
                // ignore malformed JSON-LD block
            }
        }

        return best;
    } catch {
        return null;
    }
};

// Strategy 2: Embedded SPA state (__NEXT_DATA__ / Quintype story-elements / SSR JSON)
const extractEmbeddedJsonArticle = (doc, baseUrl) => {
    const nextScript = doc.querySelector('script#__NEXT_DATA__');
    if (!nextScript?.textContent) return null;

    try {
        const data = JSON.parse(nextScript.textContent);
        const visited = new Set();
        const textBlocks = [];
        let bestHtml = '';
        let bestImage = null;
        let bestTitle = null;

        const walk = (node, depth = 0) => {
            if (!node || typeof node !== 'object' || depth > 12) return;
            if (visited.has(node)) return;
            visited.add(node);

            if (Array.isArray(node)) {
                for (const item of node) walk(item, depth + 1);
                return;
            }

            // Quintype (Prothom Alo / Dhaka Tribune / etc.) story-elements
            if (Array.isArray(node['story-elements'])) {
                for (const el of node['story-elements']) {
                    if (el?.type === 'text' && typeof el.text === 'string' && el.text.trim().length > 10) {
                        textBlocks.push(el.text.trim());
                    } else if (el?.type === 'image' && el['image-s3-key'] && !bestImage) {
                        // Ignore relative s3 keys unless full URL
                        const maybeUrl = resolveUrl(el['image-url'] || el.url, baseUrl);
                        if (maybeUrl && !isLikelyJunkImageUrl(maybeUrl)) bestImage = maybeUrl;
                    }
                }
            }

            // Common Next.js article body fields
            const htmlField = node.content || node.details || node.body || node.articleBody || node.description_html || node.news_details;
            if (typeof htmlField === 'string' && htmlField.trim().length > bestHtml.length) {
                const plain = stripTags(htmlField);
                if (plain.length > 180) {
                    bestHtml = htmlField.trim();
                }
            }

            if (!bestTitle && typeof (node.headline || node.title) === 'string' && (node.headline || node.title).length > 10) {
                bestTitle = node.headline || node.title;
            }

            if (!bestImage) {
                const candidateImg = node.cover_image || node.featured_image || node.og_image || (typeof node.image === 'string' ? node.image : node.image?.url);
                const resolved = resolveUrl(candidateImg, baseUrl);
                if (resolved && !isLikelyJunkImageUrl(resolved)) bestImage = resolved;
            }

            for (const val of Object.values(node)) {
                if (val && typeof val === 'object') walk(val, depth + 1);
            }
        };

        walk(data.props || data);

        let finalHtml = '';
        if (textBlocks.length > 0) {
            const joined = textBlocks.map((b) => (b.startsWith('<') ? b : `<p>${escapeHtml(b)}</p>`)).join('\n');
            if (stripTags(joined).length >= stripTags(bestHtml).length) {
                finalHtml = joined;
            }
        }
        if (!finalHtml && bestHtml) {
            finalHtml = /<[a-z][\s\S]*>/i.test(bestHtml)
                ? bestHtml
                : bestHtml.split(/\n+/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join('');
        }

        const plain = stripTags(finalHtml);
        if (plain.length < 150) return null;

        return {
            strategy: 'embedded-json',
            content: plain,
            contentHtml: finalHtml,
            image: bestImage,
            title: bestTitle,
        };
    } catch {
        return null;
    }
};

// Strategy 3: Site-specific & generic DOM selector extractor
const extractDomSelectorArticle = (html, url, sourceId) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    JUNK_SELECTORS.forEach((selector) => {
        doc.querySelectorAll(selector).forEach((el) => el.remove());
    });
    // Also remove top-level h1 to avoid duplicating the modal header
    doc.querySelectorAll('h1').forEach((el) => el.remove());

    normalizeDomUrlsAndImages(doc, url);

    const selectors = getSelectorsForRequest(url, sourceId);
    let bestCandidate = null;

    for (const selector of selectors) {
        let elements;
        try {
            elements = doc.querySelectorAll(selector);
        } catch {
            continue;
        }

        for (const el of elements) {
            const plain = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (plain.length < 180) continue;

            let contentHtml = el.innerHTML;

            // Special handling for Prothom Alo photo stories / multi-image articles
            const galleryItems = el.querySelectorAll('figure.qt-figure');
            if (galleryItems.length > 2) {
                let galleryHtml = '';
                galleryItems.forEach((item) => {
                    const img = item.querySelector('img');
                    const caption = item.querySelector('figcaption');
                    const src = extractBestImgSrc(img, url);
                    if (src) {
                        const capText = caption ? caption.innerHTML : '';
                        galleryHtml += `
                            <figure class="qt-figure" style="margin-bottom: 2rem; border-bottom: 1px solid #eee; padding-bottom: 1rem;">
                                <img src="${src}" style="width: 100%; height: auto; border-radius: 8px;" />
                                ${capText ? `<figcaption style="margin-top: 0.5rem; font-style: italic; color: #666;">${capText}</figcaption>` : ''}
                            </figure>
                        `;
                    }
                });
                if (galleryHtml.length > 500) {
                    contentHtml = galleryHtml + el.innerHTML;
                }
            }

            if (!bestCandidate || plain.length > bestCandidate.content.length) {
                bestCandidate = {
                    strategy: 'dom-selector',
                    content: plain,
                    contentHtml,
                };
            }
        }

        // If a high-priority site-specific selector found a substantial article, prefer it
        if (bestCandidate && bestCandidate.content.length > 400) {
            break;
        }
    }

    return bestCandidate;
};

// Strategy 4: Mozilla Readability on a clean hydrated DOM clone
const extractReadabilityArticle = async (html, url) => {
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        // Inject <base> so Readability resolves relative links cleanly
        if (url && doc.head && !doc.querySelector('base')) {
            const base = doc.createElement('base');
            base.setAttribute('href', url);
            doc.head.prepend(base);
        }

        // Remove only unambiguous chrome/ads before Readability (preserve article sections)
        const safePreClean = [
            'script', 'style', 'noscript', 'iframe',
            '.advertisement', '.adsbygoogle', '.google-ads', '.outbrain', '.taboola',
            '.related-news', '.social-share', '.jeg_ad', '.jeg_ad_section',
            '[data-testid="recommendations"]', '[data-testid="top-stories"]',
            '[data-testid="related-content"]', '[data-component="advertisement"]',
            '.well.well-sm',
        ];
        safePreClean.forEach((s) => doc.querySelectorAll(s).forEach((el) => el.remove()));

        normalizeDomUrlsAndImages(doc, url);

        const { Readability } = await import('@mozilla/readability');
        if (!Readability) return null;

        const reader = new Readability(doc, { charThreshold: 120 });
        const parsed = reader.parse();

        if (parsed && parsed.content) {
            const plain = (parsed.textContent || stripTags(parsed.content)).replace(/\s+/g, ' ').trim();
            if (plain.length >= 120) {
                return {
                    strategy: 'readability',
                    content: plain,
                    contentHtml: parsed.content,
                    title: parsed.title || null,
                    byline: parsed.byline || null,
                };
            }
        }
    } catch (e) {
        console.warn('Readability failed, using fallback strategies', e);
    }
    return null;
};

// Strategy 5: Density-based heuristic container & paragraph cluster extractor
const extractHeuristicArticle = (html, url) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    JUNK_SELECTORS.forEach((s) => doc.querySelectorAll(s).forEach((el) => el.remove()));
    normalizeDomUrlsAndImages(doc, url);

    // Score candidate containers by paragraph text density (penalizing link-heavy nav/sidebars)
    const containers = Array.from(doc.querySelectorAll('article, main, section, div'));
    let bestContainer = null;
    let bestScore = 0;

    for (const container of containers) {
        const directParagraphs = Array.from(container.querySelectorAll('p'))
            .filter((p) => (p.textContent || '').trim().length >= 35);
        if (directParagraphs.length < 2) continue;

        const totalText = directParagraphs.reduce((sum, p) => sum + p.textContent.trim().length, 0);
        if (totalText < 200) continue;

        const linkText = Array.from(container.querySelectorAll('a'))
            .reduce((sum, a) => sum + (a.textContent || '').trim().length, 0);
        const linkRatio = linkText / Math.max(totalText, 1);
        if (linkRatio > 0.45) continue;

        // Slight preference for tighter containers (fewer nested divs) so we don't pick <body> wrapper
        const nestedDivs = container.querySelectorAll('div').length;
        const score = totalText * (1 - linkRatio) - nestedDivs * 8;

        if (score > bestScore) {
            bestScore = score;
            bestContainer = {
                strategy: 'heuristic-container',
                content: directParagraphs.map((p) => p.textContent.trim()).join('\n\n'),
                contentHtml: directParagraphs.map((p) => p.outerHTML).join('\n'),
            };
        }
    }

    if (bestContainer) return bestContainer;

    // Last resort: collect all substantive paragraphs across the document
    const paragraphs = Array.from(doc.querySelectorAll('p'))
        .filter((p) => {
            const txt = (p.textContent || '').trim();
            if (txt.length < 40) return false;
            const linkLen = Array.from(p.querySelectorAll('a')).reduce((s, a) => s + (a.textContent || '').trim().length, 0);
            return linkLen / txt.length < 0.5;
        });

    if (paragraphs.length > 0) {
        const plain = paragraphs.map((p) => p.textContent.trim()).join('\n\n');
        if (plain.length >= 120) {
            return {
                strategy: 'heuristic-paragraphs',
                content: plain,
                contentHtml: paragraphs.map((p) => p.outerHTML).join('\n'),
            };
        }
    }

    return null;
};

// Score extraction candidates to pick the richest, cleanest full article
const scoreCandidate = (candidate) => {
    if (!candidate || !candidate.contentHtml) return -1;
    const plain = (candidate.content || stripTags(candidate.contentHtml)).trim();
    if (plain.length < 100) return -1;

    // Cap length bonus so a noisy wrapper with 50k chars of sidebar doesn't automatically beat a clean 4k article
    const effectiveLen = Math.min(plain.length, 15000);
    const pCount = (candidate.contentHtml.match(/<p[\s>]/gi) || []).length;
    const hasImages = /<img\s/i.test(candidate.contentHtml) ? 120 : 0;

    const strategyBonus = {
        'readability': 300,
        'dom-selector': 250,
        'json-ld': 200,
        'embedded-json': 220,
        'heuristic-container': 120,
        'heuristic-paragraphs': 50,
    }[candidate.strategy] || 0;

    return effectiveLen + Math.min(pCount, 25) * 40 + hasImages + strategyBonus;
};

// Utility to deduplicate images between lead image and content
const deduplicateImages = (html, leadImageUrl, sourceId) => {
    if (!html || !html.includes('<img')) return html;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    let modified = false;

    const getImageSignature = (imgUrl) => {
        if (!imgUrl) return '';
        try {
            return imgUrl.split('?')[0].replace(/^https?:\/\//, '').replace(/\/$/, '');
        } catch {
            return imgUrl;
        }
    };

    const leadSig = getImageSignature(leadImageUrl);
    const images = Array.from(doc.querySelectorAll('img'));

    images.forEach((img, index) => {
        const src = img.getAttribute('src');
        const dataSrc = img.getAttribute('data-src');
        const srcSig = getImageSignature(src);
        const dataSig = getImageSignature(dataSrc);

        const isBbcFirst = (sourceId === 'bbc-bangla' || sourceId === 'channel-i') && index === 0 && leadImageUrl;

        const isMatch = (leadImageUrl && isBbcFirst) ||
            (leadSig && (srcSig === leadSig || dataSig === leadSig)) ||
            (src && leadImageUrl && leadImageUrl.includes(src)) ||
            (index === 0 && leadSig && srcSig.length > 20 && leadSig.includes(srcSig.slice(0, 20)));

        if (isMatch) {
            const parent = img.closest('figure, .image-container, .wp-block-image, .css-1qn0xuy');
            if (parent && parent.classList.contains('qt-figure') && index > 0) {
                return;
            }

            if (parent) {
                const next = parent.nextElementSibling;
                if (next && (next.classList.contains('css-19g7urm') || next.querySelector('.css-19g7urm'))) {
                    next.remove();
                }
                parent.remove();
            } else {
                img.remove();
            }
            modified = true;
        }
    });

    return modified ? doc.body.innerHTML : html;
};

// Pure HTML -> Article extraction pipeline (exported for direct unit testing)
export const extractArticleFromHtml = async (html, url, sourceId) => {
    if (!html) return null;

    const parser = new DOMParser();
    const metaDoc = parser.parseFromString(html, 'text/html');
    const meta = extractPageMetadata(metaDoc, url);

    const candidates = [];

    const readabilityResult = await extractReadabilityArticle(html, url);
    if (readabilityResult) candidates.push(readabilityResult);

    const domResult = extractDomSelectorArticle(html, url, sourceId);
    if (domResult) candidates.push(domResult);

    const jsonLdResult = extractJsonLdArticleBody(html, url);
    if (jsonLdResult) candidates.push(jsonLdResult);

    const embeddedJsonResult = extractEmbeddedJsonArticle(metaDoc, url);
    if (embeddedJsonResult) candidates.push(embeddedJsonResult);

    const heuristicResult = extractHeuristicArticle(html, url);
    if (heuristicResult) candidates.push(heuristicResult);

    if (candidates.length === 0) {
        return { ampUrl: meta.ampUrl, meta, best: null };
    }

    candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
    const winner = candidates[0];

    const leadImage = meta.leadImage || winner.image || null;
    const processedHtml = deduplicateImages(
        postProcessContent(winner.contentHtml, sourceId),
        leadImage,
        sourceId
    );
    const cleanText = stripTags(processedHtml) || winner.content;

    return {
        ampUrl: meta.ampUrl,
        meta,
        best: {
            content: cleanText,
            contentHtml: processedHtml,
            image: leadImage,
            title: winner.title || meta.title || null,
            byline: winner.byline || meta.byline || null,
            publishedTime: meta.publishedTime || null,
            strategy: winner.strategy,
        },
    };
};

export const scrapeArticle = async (url, sourceId, options = {}) => {
    if (!url) return null;
    const { signal, fetcher } = options;
    const cacheKey = `${sourceId || ''}::${url}`;

    if (!fetcher && inFlightScrapes.has(cacheKey)) {
        return inFlightScrapes.get(cacheKey);
    }

    const fetchHtml = fetcher || ((targetUrl, fetchSignal) =>
        fetchResilientText(targetUrl, {
            signal: fetchSignal,
            timeoutMs: 9000,
            proxyTimeoutMs: 7000,
            validate: isValidHtmlPayload,
        })
    );

    const work = (async () => {
        try {
            console.log(`📄 Scraping: ${url}`);
            const html = await fetchHtml(url, signal);
            if (!html || signal?.aborted) return null;

            const primary = await extractArticleFromHtml(html, url, sourceId);
            if (signal?.aborted) return null;

            let best = primary?.best || null;

            // Automatic AMP fallback if primary extraction is missing or suspiciously thin (< 350 chars)
            if ((!best || best.content.length < 350) && primary?.ampUrl && primary.ampUrl !== url) {
                console.log(`⚡ Primary content thin/missing, trying AMP URL: ${primary.ampUrl}`);
                const ampHtml = await fetchHtml(primary.ampUrl, signal);
                if (ampHtml && !signal?.aborted) {
                    const ampExtracted = await extractArticleFromHtml(ampHtml, primary.ampUrl, sourceId);
                    if (ampExtracted?.best && (!best || ampExtracted.best.content.length > best.content.length)) {
                        best = {
                            ...ampExtracted.best,
                            image: ampExtracted.best.image || best?.image || primary?.meta?.leadImage || null,
                            title: ampExtracted.best.title || best?.title || primary?.meta?.title || null,
                            byline: ampExtracted.best.byline || best?.byline || primary?.meta?.byline || null,
                        };
                    }
                }
            }

            if (best && best.content.length >= 100) {
                return best;
            }

            return null;
        } catch (error) {
            if (error?.name !== 'AbortError') {
                console.error('Scrape error:', error);
            }
            return null;
        } finally {
            if (!fetcher) {
                inFlightScrapes.delete(cacheKey);
            }
        }
    })();

    if (!fetcher) {
        inFlightScrapes.set(cacheKey, work);
    }
    return work;
};
