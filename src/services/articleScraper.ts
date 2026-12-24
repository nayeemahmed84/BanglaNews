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
    fetchResilientTextWithMeta,
    isValidHtmlPayload,
    resolveUrl,
    resolveDocumentBaseUrl,
    extractBestImgSrc,
    isLikelyJunkImageUrl,
    normalizeDomUrlsAndImages,
    pickBestSrcsetUrl,
} from './scraperHttp';
import {
    normalizeBanglaText,
    isFooterOrBoilerplate,
    decodeStrayHtmlEntities,
    stripBoilerplateBlocksFromRoot,
    trimToMainProseIsland,
    deduplicateBlocksInRoot,
    cleanInlineNoiseInRoot,
    extractFingerprintableBlocks,
    extractElementNoiseSelectors,
    extractInlinePatternCandidates,
    normalizeMediaUrlForLearning,
    stripLearnedSelectorsFromRoot,
    stripLearnedMediaFromRoot,
    stripUserNoisePatternsFromRoot,
    createEmptyCleanerObservation,
    formatArticleHtmlForReadability,
    type CleanerObservation,
    type LearnedCleanerProfile,
} from '../utils/articleCleaner';
import {
    getLearnedCleanerProfile,
    recordCleanerObservations,
} from './database/repositories/boilerplateRepository';
import {
    getDomainScraperProfile,
    isGenericContainerSelector,
    normalizeHostname,
    recordDomainScraperOutcome,
} from './database/repositories/scraperProfileRepository';
import {
    scrapeRenderedHtml,
    verifyAndScrapeHtml,
    isTauriDesktop,
    isHostVerifiedInWebview,
} from './webviewScraper';
import { logger } from './logger';
import { isNonArticleMediaUrl } from '../utils/mediaArticleFilter';
import { isGoogleNewsArticleUrl, resolveGoogleNewsUrl } from './googleNewsResolver';

export { isFooterOrBoilerplate, formatArticleHtmlForReadability };

export type ExtractionStrategy =
    | 'readability'
    | 'dom-selector'
    | 'json-ld'
    | 'embedded-json'
    | 'nuxt-remix'
    | 'microdata'
    | 'wp-rest'
    | 'heuristic-container'
    | 'heuristic-paragraphs';

export interface ExtractedCandidate {
    strategy: ExtractionStrategy;
    content: string;
    contentHtml: string;
    image?: string | null;
    title?: string | null;
    byline?: string | null;
    matchedSelector?: string | null;
}

export interface PageMetadata {
    title: string | null;
    byline: string | null;
    publishedTime: string | null;
    ampUrl: string | null;
    leadImage: string | null;
}

export interface ScrapedArticleResult {
    content: string;
    contentHtml: string;
    image: string | null;
    title: string | null;
    byline: string | null;
    publishedTime: string | null;
    strategy: ExtractionStrategy;
}

export interface ExtractArticleResult {
    ampUrl: string | null;
    meta: PageMetadata;
    best: ScrapedArticleResult | null;
}

export interface CleanArticleDomOptions {
    title?: string | null;
    learnedHashes?: Set<string> | null;
    learnedProfile?: LearnedCleanerProfile | null;
    observations?: CleanerObservation | null;
}

export interface ExtractArticleOptions {
    expectedTitle?: string | null;
    finalUrl?: string | null;
    preferredSelector?: string | null;
    learnedHashes?: Set<string> | null;
    learnedProfile?: LearnedCleanerProfile | null;
    recordFingerprints?: boolean;
}

export interface ScrapeArticleOptions {
    expectedTitle?: string | null;
    signal?: AbortSignal;
    fetcher?: (url: string, signal?: AbortSignal) => Promise<string | null>;
    renderedFetcher?: (url: string, signal?: AbortSignal) => Promise<string | null>;
}

const inFlightScrapes = new Map<string, Promise<ScrapedArticleResult | null>>();

// Site-specific selectors keyed by sourceId
const CONTENT_SELECTORS: Record<string, string[]> = {
    'jago-news': ['.dp2-body', '.content-details', '.news-content', '.article-content', '.news-details'],
    'risingbd': ['.article-content', '.news-details', '.content-body', '.details-body'],
    'prothom-alo': ['.story-content', '.story-element-text', '.storyPageMetaData-m__story-content', 'article', '.content'],
    'bdnews24': ['.print-story-body', '.details-brief', '.article-content', '.print-only', '.custombody', '.story-body'],
    'somoy-tv': ['.news-details', '.news-content', '.article-body', '.content'],
    'ntv': ['.news-details', '.section-content', '.article-content', '.content'],
    'channel-i': ['.content-inner', '.entry-content', '.news-details', '.article-content'],
    'daily-star': ['.pb-20.clearfix', '.article-content', '.story-content', '.node-content', '.detailed-content'],
    'bbc-bangla': ['[data-testid="main-content"]', 'main[role="main"]', 'article', 'main', '.bbc-news-article'],
};

// Hostname-based selectors so custom user-added news sites also get accurate extraction
const HOSTNAME_SELECTORS: Record<string, string[]> = {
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
    'kalerkantho.com': ['.newsArticle', '.news-details-content', '.some-class-name2', '.article-content', '.details-text', '.details-body'],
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
    'bonikbarta.com': ['.news-details', '.article-content', '.details-body'],
    'mzamin.com': ['.details-text', '.news-details', '.article-content'],
    'dailyinqilab.com': ['.description', '.news-details', '.article-content'],
    'dailynayadiganta.com': ['.news-content', '.news-details', '.article-content'],
    'deshrupantor.com': ['.news-details', '.details-content', '.article-content'],
    'kalbela.com': ['.dtl_content_block', '.details-content', '.dtl-content', '#details-content', '.news-details', '.article-content'],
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
    'script', 'style', 'nav', 'footer', 'aside', 'noscript', 'iframe', 'form', 'button', 'select', 'input', 'textarea',
    '.datepicker', '.date-picker', '.ui-datepicker', '.flatpickr-calendar', '.react-datepicker', '.air-datepicker',
    '.archive-calendar', '.archive-widget', '.calendar-widget', '.calendar-box',
    '[class*="datepicker"]', '[class*="date-picker"]',
    '.sidebar', '.advertisement', '.ad', '.ads', '.ad-container', '.ad-wrapper',
    '.inline-ad', '.ad-slot', '.ad-unit', '.ad-box', '.ad-label', '.ad-banner',
    '.social-share', '.share-buttons', '.share-box',
    '.related-news', '.related-articles', '.more-news', '.most-read',
    '.next-news', '.next-article', '.infinite-scroll-next', '.load-more-news',
    '[class*="next-news"]', '[class*="next-article"]', '[class*="related-story"]', '[class*="more-story"]',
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
    // JagoNews24 Next.js chrome & inline widgets
    '.read-more-body', '.read-more-content', '.details-follow-block',
    '.details-tags-list', '.details-related-section', '.details-ad-banner',
    '.article-share-sidebar', '.article-gear-sidebar', '.details-meta',
    '[role="contentinfo"]', '.footer', '#footer', '.site-footer', '.footer-info',
    '.copyright', '.editor-info', '.imprint',
];

const escapeHtml = (str: unknown): string =>
    String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

const stripTags = (html: unknown): string =>
    String(html || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const getSelectorsForRequest = (
    url: string | null | undefined,
    sourceId?: string | null,
    preferredSelector?: string | null
): string[] => {
    const selectors: string[] = [];
    if (preferredSelector && preferredSelector.trim() && !isGenericContainerSelector(preferredSelector)) {
        selectors.push(preferredSelector.trim());
    }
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
export const postProcessContent = (html: string | null | undefined, sourceId?: string | null): string => {
    if (!html) return '';

    const noisePatterns = [
        /(?:^|>|\n)\s*সংশ্লিষ্ট খবর:[^<\n\r]*/gi,
        /(?:^|>|\n)\s*আরও পড়ুন:[^<\n\r]*/gi,
        /(?:^|>|\n)\s*বিজ্ঞাপন:[^<\n\r]*/gi,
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
        /প্রকাশ:\s*(?=[^\n<]*[০-৯])[০-৯\-/:\s]+/gi,
        /আপডেট:\s*(?=[^\n<]*[০-৯])[০-৯\-/:\s]+/gi,
        /Published:\s*(?=[^\n<]*[0-9])[0-9\-/:\s]+/gi,
        /Updated:\s*(?=[^\n<]*[0-9])[0-9\-/:\s]+/gi,
    ];

    let clean = html;

    // JagoNews-specific trailing reporter initials and recruitment footer
    if (sourceId === 'jago-news') {
        const tailStart = Math.max(0, clean.length - 450);
        const tail = clean.slice(tailStart);

        const recruitmentRegex = /পাঠকপ্রিয় অনলাইন নিউজ পোর্টাল জাগোনিউজ২৪\.কমে লিখতে পারেন আপনিও।/i;
        // Match only a trailing standalone email paragraph or JagoNews reporter email at the end of the article
        const emailLineRegex = /<(?:p|div)[^>]*>\s*(?:[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|[^<]{0,80}@jagonews24\.com[^<]*)\s*<\/(?:p|div)>\s*$/i;

        let tailTrimIndex = -1;
        const recruitmentMatch = tail.match(recruitmentRegex);
        if (recruitmentMatch && recruitmentMatch.index !== undefined) {
            tailTrimIndex = recruitmentMatch.index;
        }
        const emailMatch = tail.match(emailLineRegex);
        if (emailMatch && emailMatch.index !== undefined && (tailTrimIndex === -1 || emailMatch.index < tailTrimIndex)) {
            tailTrimIndex = emailMatch.index;
        }

        if (tailTrimIndex !== -1) {
            const cutPoint = tailStart + tailTrimIndex;
            // Only cut cleanly at or after the last complete block boundary so we don't sever open tags
            const prefix = clean.slice(0, cutPoint);
            if (!/<[a-z][^>]*$/i.test(prefix)) {
                clean = prefix;
            }
        }

        // Remove ONLY trailing JagoNews reporter/editor initial pairs like এসএনআর/এএসএম (never mid-sentence pairs like ছাত্র/ছাত্রী)
        clean = clean.replace(/(?:^|[\s।.,>])[\u0980-\u09FF]{2,8}\s*\/\s*[\u0980-\u09FF]{2,8}\s*(?=(?:<\/p>|<\/div>|\s)*$)/g, (m) =>
            m.startsWith('।') || m.startsWith('>') ? m[0] : ''
        );
    }

    for (const pattern of noisePatterns) {
        clean = clean.replace(pattern, (match) => (match.startsWith('>') ? '>' : ''));
    }

    return clean.trim();
};

// Extract rich page metadata (lead image, title, byline, publishedTime, ampUrl)
const extractPageMetadata = (doc: Document, baseUrl?: string | null): PageMetadata => {
    const getMeta = (selectors: string[]): string | null => {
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
            const bg = (el as HTMLElement).style?.backgroundImage || el.getAttribute('style') || '';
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
export const extractJsonLdArticleBody = (
    htmlOrDoc: string | Document,
    baseUrl: string | null = null,
    pageTitle: string | null = null
): ExtractedCandidate | null => {
    try {
        const doc =
            typeof htmlOrDoc === 'string'
                ? new DOMParser().parseFromString(htmlOrDoc, 'text/html')
                : htmlOrDoc;
        const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
        let best: ExtractedCandidate | null = null;
        let bestScore = -1;

        for (const script of scripts) {
            try {
                const raw = script.textContent?.trim();
                if (!raw) continue;
                const parsed: unknown = JSON.parse(raw);
                const stack: unknown[] = [parsed];

                while (stack.length > 0) {
                    const rawNode = stack.pop();
                    if (!rawNode || typeof rawNode !== 'object') continue;
                    if (Array.isArray(rawNode)) {
                        rawNode.forEach((child) => stack.push(child));
                        continue;
                    }
                    const node = rawNode as Record<string, unknown>;
                    if (Array.isArray(node['@graph'])) {
                        stack.push(node['@graph']);
                    }

                    if (typeof node.articleBody === 'string' && node.articleBody.trim().length > 100) {
                        const decodedBody = decodeStrayHtmlEntities(node.articleBody.trim());
                        const body = decodedBody.trim();
                        const nodeHeadline =
                            (typeof node.headline === 'string' ? decodeStrayHtmlEntities(node.headline) : null) ||
                            (typeof node.name === 'string' ? decodeStrayHtmlEntities(node.name) : null) ||
                            null;
                        const relevance = analyzeTitleBodyRelevance(body, pageTitle);
                        const titleMatchBonus = nodeHeadline && pageTitle
                            ? computeTitleRelevanceBonus(nodeHeadline, pageTitle)
                            : 0;
                        const candidateScore =
                            computeTitleRelevanceBonus(body, pageTitle) * 2 +
                            titleMatchBonus +
                            (relevance.totalTokens >= 3 && !relevance.isRelevant ? -6000 : 0) +
                            Math.min(body.length, 3000);

                        if (!best || candidateScore > bestScore) {
                            bestScore = candidateScore;
                            const paragraphs = body
                                .split(/\n+/)
                                .map((p) => p.trim())
                                .filter(Boolean)
                                .map((p) => `<p>${escapeHtml(p)}</p>`)
                                .join('');

                            const imgField = node.image;
                            const rawImg =
                                typeof imgField === 'string'
                                    ? imgField
                                    : Array.isArray(imgField)
                                        ? (typeof imgField[0] === 'string'
                                            ? imgField[0]
                                            : (imgField[0] as { url?: string } | undefined)?.url || null)
                                        : (imgField as { url?: string } | null)?.url || null;
                            const resolvedImg = resolveUrl(rawImg, baseUrl);

                            const authorField = node.author;
                            const author =
                                typeof authorField === 'string'
                                    ? authorField
                                    : Array.isArray(authorField)
                                        ? authorField
                                              .map((a) => (typeof a === 'string' ? a : (a as { name?: string } | null)?.name))
                                              .filter((v): v is string => Boolean(v))
                                              .join(', ')
                                        : (authorField as { name?: string } | null)?.name || null;

                            best = {
                                strategy: 'json-ld',
                                content: body,
                                contentHtml: paragraphs,
                                image: resolvedImg && !isLikelyJunkImageUrl(resolvedImg) ? resolvedImg : null,
                                title: nodeHeadline,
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

// Keys in embedded Next.js / SPA state that hold lists of OTHER articles (sidebars, related, latest, etc.)
const IGNORED_EMBEDDED_JSON_KEYS = /^(?:related|latest|popular|most_?read|trending|recommended|more_?news|other_?news|recent|breaking|sidebar|widget|menu|nav|footer|header|top_?news|featured|slider|marquee|category_?news|district_?news|sub_?news|extra_?news|read_?more)/i;

// Extract article body from Next.js App Router RSC streaming payloads (self.__next_f.push)
const extractNextAppRouterArticle = (doc: Document, pageTitle: string | null = null): ExtractedCandidate | null => {
    const scripts = Array.from(doc.querySelectorAll('script'));
    let combinedPayload = '';

    for (const script of scripts) {
        const txt = script.textContent || '';
        if (!txt.includes('__next_f.push')) continue;

        const matches = txt.matchAll(/(?:self|window)\.__next_f\.push\(\[\s*\d+\s*,\s*("(?:[^"\\]|\\.)*")\s*\]\)/g);
        for (const match of matches) {
            try {
                const unescaped = JSON.parse(match[1]);
                if (typeof unescaped === 'string' && unescaped.length > 50) {
                    combinedPayload += '\n' + unescaped;
                }
            } catch {
                // ignore malformed chunk
            }
        }
    }

    if (combinedPayload.length < 200) return null;

    // Look for embedded JSON string fields holding HTML article bodies, preferring title-relevant bodies
    const fieldRegex = /"(?:content|details|body|articleBody|news_details|description_html|story_details|content_details)"\s*:\s*("(?:[^"\\]|\\.)*")/gi;
    let bestHtml = '';
    let bestScore = -1;
    for (const match of combinedPayload.matchAll(fieldRegex)) {
        try {
            const val = JSON.parse(match[1]);
            if (typeof val === 'string') {
                const plain = stripTags(val);
                if (plain.length >= 180 && !isFooterOrBoilerplate(plain)) {
                    const relevance = analyzeTitleBodyRelevance(plain, pageTitle);
                    const relevanceScore = computeTitleRelevanceBonus(plain, pageTitle);
                    const irrelevantPenalty = relevance.totalTokens >= 3 && !relevance.isRelevant ? -6000 : 0;
                    const score = relevanceScore * 2 + irrelevantPenalty + Math.min(plain.length, 2500);
                    if (score > bestScore) {
                        bestScore = score;
                        bestHtml = val;
                    }
                }
            }
        } catch {
            // ignore malformed JSON string
        }
    }

    if (bestHtml) {
        const htmlContent = /<[a-z][\s\S]*>/i.test(bestHtml)
            ? bestHtml
            : bestHtml.split(/\n+/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join('');
        const plain = stripTags(htmlContent);
        if (plain.length >= 150) {
            return {
                strategy: 'embedded-json',
                content: plain,
                contentHtml: htmlContent,
            };
        }
    }

    return null;
};

// Strategy 2: Embedded SPA state (__NEXT_DATA__ / Next.js App Router __next_f / Quintype story-elements)
const extractEmbeddedJsonArticle = (
    doc: Document,
    baseUrl?: string | null,
    pageTitle: string | null = null
): ExtractedCandidate | null => {
    const nextScript = doc.querySelector('script#__NEXT_DATA__');
    if (!nextScript?.textContent) {
        return extractNextAppRouterArticle(doc, pageTitle);
    }

    try {
        const data = JSON.parse(nextScript.textContent) as Record<string, unknown>;
        const visited = new Set<object>();
        let bestHtml = '';
        let bestScore = -1;
        let bestImage: string | null = null;
        let bestTitle: string | null = null;
        let fallbackImage: string | null = null;
        let fallbackTitle: string | null = null;

        const considerCandidate = (
            rawHtml: string,
            nodeTitle: string | null,
            nodeImage: string | null
        ): void => {
            const trimmed = rawHtml.trim();
            const plain = stripTags(trimmed);
            if (plain.length <= 180 || isFooterOrBoilerplate(plain)) return;

            const relevance = analyzeTitleBodyRelevance(plain, pageTitle);
            const bodyRelevance = computeTitleRelevanceBonus(plain, pageTitle);
            const titleRelevance = nodeTitle ? computeTitleRelevanceBonus(nodeTitle, pageTitle) : 0;
            const irrelevantPenalty = relevance.totalTokens >= 3 && !relevance.isRelevant ? -6000 : 0;
            const score = titleRelevance * 2 + bodyRelevance * 2 + irrelevantPenalty + Math.min(plain.length, 2500);
            if (score > bestScore) {
                bestScore = score;
                bestHtml = trimmed;
                bestTitle = nodeTitle || bestTitle;
                bestImage = nodeImage || bestImage;
            }
        };

        const walk = (rawNode: unknown, depth = 0): void => {
            if (!rawNode || typeof rawNode !== 'object' || depth > 12) return;
            if (visited.has(rawNode)) return;
            visited.add(rawNode);

            if (Array.isArray(rawNode)) {
                for (const item of rawNode) walk(item, depth + 1);
                return;
            }

            const node = rawNode as Record<string, unknown>;

            const rawTitle = node.headline || node.title || node.news_title || node.n_head;
            const nodeTitle = typeof rawTitle === 'string' && rawTitle.trim().length > 10 ? rawTitle.trim() : null;
            if (!fallbackTitle && nodeTitle) {
                fallbackTitle = nodeTitle;
            }

            const rawImg =
                node.cover_image ||
                node.featured_image ||
                node.og_image ||
                (typeof node.image === 'string' ? node.image : (node.image as { url?: string } | null)?.url);
            const resolvedNodeImg = typeof rawImg === 'string' ? resolveUrl(rawImg, baseUrl) : null;
            let nodeImage = resolvedNodeImg && !isLikelyJunkImageUrl(resolvedNodeImg) ? resolvedNodeImg : null;
            if (!fallbackImage && nodeImage) {
                fallbackImage = nodeImage;
            }

            // Quintype (Prothom Alo / Dhaka Tribune / etc.) story-elements — grouped per story node
            if (Array.isArray(node['story-elements'])) {
                const storyBlocks: string[] = [];
                for (const rawEl of node['story-elements']) {
                    const el = rawEl as Record<string, unknown> | null;
                    if (el?.type === 'text' && typeof el.text === 'string' && el.text.trim().length > 10) {
                        storyBlocks.push(el.text.trim());
                    } else if (el?.type === 'image' && el['image-s3-key'] && !nodeImage) {
                        const candidate =
                            (typeof el['image-url'] === 'string' ? el['image-url'] : null) ||
                            (typeof el.url === 'string' ? el.url : null);
                        const maybeUrl = resolveUrl(candidate, baseUrl);
                        if (maybeUrl && !isLikelyJunkImageUrl(maybeUrl)) {
                            nodeImage = maybeUrl;
                            if (!fallbackImage) fallbackImage = maybeUrl;
                        }
                    }
                }
                if (storyBlocks.length > 0) {
                    const joined = storyBlocks
                        .map((b) => (b.startsWith('<') ? b : `<p>${escapeHtml(b)}</p>`))
                        .join('\n');
                    considerCandidate(joined, nodeTitle, nodeImage);
                }
            }

            // Common Next.js article body fields — score by title relevance so a longer related/latest article cannot win
            const htmlField = node.content || node.details || node.body || node.articleBody || node.description_html || node.news_details;
            if (typeof htmlField === 'string') {
                considerCandidate(htmlField, nodeTitle, nodeImage);
            }

            for (const [key, val] of Object.entries(node)) {
                if (IGNORED_EMBEDDED_JSON_KEYS.test(key)) continue;
                if (val && typeof val === 'object') walk(val, depth + 1);
            }
        };

        walk(data.props || data);

        const finalHtml = bestHtml
            ? (/<[a-z][\s\S]*>/i.test(bestHtml)
                ? bestHtml
                : bestHtml.split(/\n+/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join(''))
            : '';

        const plain = stripTags(finalHtml);
        if (plain.length < 150) return null;

        return {
            strategy: 'embedded-json',
            content: plain,
            contentHtml: finalHtml,
            image: bestImage || fallbackImage,
            title: bestTitle || fallbackTitle,
        };
    } catch {
        return null;
    }
};

// Strategy 3: Site-specific & generic DOM selector extractor
const extractDomSelectorArticle = (
    docOrHtml: Document | string,
    url?: string | null,
    sourceId?: string | null,
    pageTitle: string | null = null,
    preferredSelector?: string | null
): ExtractedCandidate | null => {
    const doc =
        typeof docOrHtml === 'string'
            ? new DOMParser().parseFromString(docOrHtml, 'text/html')
            : docOrHtml;

    // Hydrate lazy-loaded & <noscript> images before JUNK_SELECTORS removes <noscript>
    normalizeDomUrlsAndImages(doc, url);

    JUNK_SELECTORS.forEach((selector) => {
        doc.querySelectorAll(selector).forEach((el) => el.remove());
    });
    // Also remove top-level h1 to avoid duplicating the modal header
    doc.querySelectorAll('h1').forEach((el) => el.remove());

    const selectors = getSelectorsForRequest(url, sourceId, preferredSelector);
    let bestCandidate: ExtractedCandidate | null = null;
    let bestScore = -Infinity;
    let bestIsRelevant = false;

    for (const selector of selectors) {
        let elements: NodeListOf<Element>;
        try {
            elements = doc.querySelectorAll(selector);
        } catch {
            continue;
        }

        for (let idx = 0; idx < elements.length; idx++) {
            const el = elements[idx];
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
                                <img src="${escapeHtml(src)}" style="width: 100%; height: auto; border-radius: 8px;" />
                                ${capText ? `<figcaption style="margin-top: 0.5rem; font-style: italic; color: #666;">${capText}</figcaption>` : ''}
                            </figure>
                        `;
                    }
                });
                if (galleryHtml.length > 500) {
                    contentHtml = galleryHtml + el.innerHTML;
                }
            }

            const relevance = analyzeTitleBodyRelevance(plain, pageTitle);
            const relevanceBonus = computeTitleRelevanceBonus(plain, pageTitle);
            const irrelevantPenalty = relevance.totalTokens >= 3 && !relevance.isRelevant ? -6000 : 0;
            // Penalize outer containers wrapping multiple distinct <article> / .newsArticle / .news-details-content items (infinite scroll)
            const nestedArticles = countTopLevelArticleBlocksInElement(el);
            const multiArticlePenalty = nestedArticles > 1 ? nestedArticles * 1800 : 0;
            // Slight preference for the first matching element (main article before infinite-scroll next articles)
            const orderPenalty = idx * 120;
            const score =
                Math.min(plain.length, 3500) +
                relevanceBonus -
                multiArticlePenalty -
                orderPenalty +
                irrelevantPenalty;

            if (!bestCandidate || score > bestScore) {
                bestScore = score;
                bestIsRelevant = relevance.isRelevant && nestedArticles <= 1;
                bestCandidate = {
                    strategy: 'dom-selector',
                    content: plain,
                    contentHtml,
                    matchedSelector: selector,
                };
            }
        }

        // If a specific selector found a substantial, single-article, title-relevant body, prefer it.
        // Never short-circuit on generic wrapper selectors (e.g. `main`, `article`, `section`) before checking tighter ones.
        if (
            bestCandidate &&
            bestCandidate.content.length > 400 &&
            bestIsRelevant &&
            !isGenericContainerSelector(selector)
        ) {
            break;
        }
    }

    return bestCandidate;
};

// Strategy 4: Mozilla Readability on a clean hydrated DOM clone
const extractReadabilityArticle = async (
    docOrHtml: Document | string,
    url?: string | null,
    pageTitle: string | null = null
): Promise<ExtractedCandidate | null> => {
    try {
        const doc =
            typeof docOrHtml === 'string'
                ? new DOMParser().parseFromString(docOrHtml, 'text/html')
                : docOrHtml;

        // Inject <base> so Readability resolves relative links cleanly
        if (url && doc.head && !doc.querySelector('base')) {
            const base = doc.createElement('base');
            base.setAttribute('href', url);
            doc.head.prepend(base);
        }

        // Hydrate lazy-loaded & <noscript> images before safePreClean removes <noscript>
        normalizeDomUrlsAndImages(doc, url);

        // Remove unambiguous chrome/footer/nav/ads/form/calendar widgets before Readability (preserve article sections)
        const safePreClean = [
            'script', 'style', 'noscript', 'iframe', 'footer', 'nav', 'aside', 'header',
            'form', 'button', 'select', 'input', 'textarea',
            '.datepicker', '.date-picker', '.ui-datepicker', '.flatpickr-calendar', '.react-datepicker', '.air-datepicker',
            '.archive-calendar', '.archive-widget', '.calendar-widget', '.calendar-box',
            '[class*="datepicker"]', '[class*="date-picker"]',
            '.footer', '#footer', '[role="contentinfo"]', '[role="navigation"]', '[role="complementary"]',
            '.advertisement', '.inline-ad', '.ad-slot', '.ad-unit', '.ad-box', '.ad-label', '.adsbygoogle', '.google-ads', '.outbrain', '.taboola',
            '.related-news', '.social-share', '.jeg_ad', '.jeg_ad_section',
            '.next-news', '.next-article', '.infinite-scroll-next', '.load-more-news',
            '[class*="next-news"]', '[class*="next-article"]', '[class*="related-story"]', '[class*="more-story"]',
            '[data-testid="recommendations"]', '[data-testid="top-stories"]',
            '[data-testid="related-content"]', '[data-component="advertisement"]',
            '.well.well-sm',
            '.read-more-body', '.read-more-content', '.details-follow-block',
            '.details-tags-list', '.details-related-section', '.details-ad-banner',
            '.article-share-sidebar', '.article-gear-sidebar', '.details-meta',
        ];
        safePreClean.forEach((s) => doc.querySelectorAll(s).forEach((el) => el.remove()));

        // On infinite-scroll / multi-article pages (e.g. Kaler Kantho), Readability can merge
        // sibling <article> / .newsArticle / .news-details-content blocks into a single parent wrapper.
        // Keep only the primary title-matching article block before invoking Readability.
        const pruned = pruneDocToPrimaryArticleBlock(doc, pageTitle);
        if (!pruned) return null;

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
const extractHeuristicArticle = (
    docOrHtml: Document | string,
    url?: string | null,
    pageTitle: string | null = null
): ExtractedCandidate | null => {
    const doc =
        typeof docOrHtml === 'string'
            ? new DOMParser().parseFromString(docOrHtml, 'text/html')
            : docOrHtml;

    normalizeDomUrlsAndImages(doc, url);
    JUNK_SELECTORS.forEach((s) => doc.querySelectorAll(s).forEach((el) => el.remove()));

    // Never concatenate paragraphs across sibling <article> / .newsArticle / .news-details-content blocks
    // (which strips <article> boundaries and defeats multi-article detection downstream).
    const pruned = pruneDocToPrimaryArticleBlock(doc, pageTitle);
    if (!pruned) return null;

    // Score candidate containers by paragraph text density + title relevance (penalizing link-heavy nav/sidebars & multi-article wrappers)
    const containers = Array.from(doc.querySelectorAll('article, main, section, div'));
    let bestContainer: ExtractedCandidate | null = null;
    let bestScore = -Infinity;

    for (const container of containers) {
        const nestedArticles = countTopLevelArticleBlocksInElement(container);
        if (nestedArticles > 1) continue;

        const directParagraphs = Array.from(container.querySelectorAll('p'))
            .filter((p) => (p.textContent || '').trim().length >= 35);
        if (directParagraphs.length < 2) continue;

        const plain = directParagraphs.map((p) => (p.textContent || '').trim()).join('\n\n');
        const totalText = plain.length;
        if (totalText < 200) continue;

        const linkText = Array.from(container.querySelectorAll('a'))
            .reduce((sum, a) => sum + (a.textContent || '').trim().length, 0);
        const linkRatio = linkText / Math.max(totalText, 1);
        if (linkRatio > 0.45) continue;

        // Slight preference for tighter containers (fewer nested divs) and single-article blocks
        const nestedDivs = container.querySelectorAll('div').length;
        const relevance = analyzeTitleBodyRelevance(plain, pageTitle);
        const relevanceBonus = computeTitleRelevanceBonus(plain, pageTitle);
        const irrelevantPenalty = relevance.totalTokens >= 3 && !relevance.isRelevant ? -6000 : 0;
        const score =
            Math.min(totalText, 4000) * (1 - linkRatio) -
            nestedDivs * 8 +
            relevanceBonus +
            irrelevantPenalty;

        if (score > bestScore) {
            bestScore = score;
            bestContainer = {
                strategy: 'heuristic-container',
                content: plain,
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
        const plain = paragraphs.map((p) => (p.textContent || '').trim()).join('\n\n');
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

// Core grammatical stopwords excluded even for very short titles
const CORE_TITLE_STOP_WORDS = new Set([
    'এবং', 'কিন্তু', 'তবে', 'অথবা', 'থেকে', 'জন্য', 'করে', 'করেছে', 'করেছেন', 'হয়ে', 'হয়েছে', 'হয়েছেন',
    'ছিল', 'ছিলেন', 'হবে', 'হবেন', 'তার', 'তাঁর', 'তাদের', 'এই', 'সেই', 'যার', 'যারা', 'নিয়ে', 'দিয়ে',
    'সঙ্গে', 'সাথে', 'মধ্যে', 'উপর', 'নিচে', 'দিকে', 'কাছে', 'পর্যন্ত', 'হিসেবে', 'বিষয়ে',
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'has', 'had', 'are', 'was', 'were',
    'will', 'would', 'could', 'should', 'into', 'over', 'after', 'before', 'about', 'amid', 'under',
]);

// Ubiquitous news/portal filler words that appear in almost every Bangladeshi news article
// and should not by themselves make an unrelated article look relevant to a headline
const UBIQUITOUS_NEWS_WORDS = new Set([
    ...CORE_TITLE_STOP_WORDS,
    'বাংলাদেশ', 'বাংলাদেশের', 'বাংলাদেশে', 'সরকার', 'সরকারের', 'সরকারি', 'ঢাকা', 'ঢাকায়', 'ঢাকার',
    'দেশ', 'দেশের', 'দেশে', 'জাতীয়', 'আন্তর্জাতিক', 'সংবাদ', 'খবর', 'নিউজ', 'প্রতিবেদন', 'অনলাইন',
    'কালের', 'কণ্ঠ', 'প্রথম', 'আলো', 'ডেইলি', 'স্টার', 'পোস্ট', 'বিডি',
    'জানান', 'জানালেন', 'জানাল', 'জানিয়েছে', 'জানিয়েছেন', 'বলেন', 'বললেন', 'বলেছে', 'বলেছেন',
    'থাকার', 'থাকবে', 'থাকছে', 'পাশে', 'এবার', 'নতুন', 'আরও', 'সব', 'বড়', 'বেশি', 'কম',
    'অভিযোগ', 'বিরুদ্ধে', 'ঘটনা', 'ঘটনায়', 'ঘটনার', 'নিশ্চিত', 'তথ্য', 'সূত্রে', 'কারণে',
    'দুই', 'তিন', 'চার', 'পাঁচ', 'একজন', 'একাধিক', 'ব্যক্তি', 'জানায়',
    'bangladesh', 'government', 'dhaka', 'news', 'report', 'today', 'latest', 'online', 'says', 'said',
]);

const extractTitleTokens = (title: string | null | undefined): string[] => {
    if (!title) return [];
    const normalized = normalizeBanglaText(title)
        .toLowerCase()
        // Strip trailing portal suffix like " | কালের কণ্ঠ" or " - Prothom Alo"
        .replace(/\s*[|–—]\s*[^|–—]{2,40}$/, '')
        .trim();
    const rawTokens = normalized
        .split(/[\s,।?!:;\-–—|"'()[\]{}]+/)
        .filter((w) => w.length >= 3);
    const distinctive = Array.from(new Set(rawTokens.filter((w) => !UBIQUITOUS_NEWS_WORDS.has(w))));
    if (distinctive.length >= 2) return distinctive;
    return Array.from(new Set(rawTokens.filter((w) => !CORE_TITLE_STOP_WORDS.has(w))));
};

const tokenMatchesBody = (token: string, lowerBody: string): boolean => {
    if (lowerBody.includes(token)) return true;
    // Handle Bengali/English inflections by matching a 4+ char stem prefix
    if (token.length >= 5 && lowerBody.includes(token.slice(0, token.length - 2))) {
        return true;
    }
    return false;
};

const ARTICLE_BLOCK_SELECTOR = 'article, .newsArticle, .news-details-content';

const countTopLevelArticleBlocksInElement = (root: Element | Document): number => {
    const nodes = Array.from(root.querySelectorAll(ARTICLE_BLOCK_SELECTOR));
    if (nodes.length <= 1) return nodes.length;
    const topLevel = nodes.filter(
        (el) => !nodes.some((other) => other !== el && other.contains(el))
    );
    const substantive = topLevel.filter(
        (el) => (el.textContent || '').replace(/\s+/g, ' ').trim().length >= 120
    );
    return substantive.length;
};

/**
 * On infinite-scroll / multi-article pages (e.g. Kaler Kantho), prunes sibling
 * top-level article blocks down to the single best title-matching block.
 * Returns `false` if multiple substantive blocks exist and none individually match `pageTitle`
 * (preventing unrelated stories from being flattened/merged into one body).
 */
const pruneDocToPrimaryArticleBlock = (doc: Document, pageTitle: string | null): boolean => {
    const allArticleNodes = Array.from(doc.querySelectorAll(ARTICLE_BLOCK_SELECTOR));
    const topLevelArticles = allArticleNodes.filter(
        (el) => !allArticleNodes.some((other) => other !== el && other.contains(el))
    );
    if (topLevelArticles.length <= 1) return true;

    const substantive = topLevelArticles.filter(
        (el) => (el.textContent || '').replace(/\s+/g, ' ').trim().length >= 140
    );
    if (substantive.length <= 1) return true;

    let primaryEl = substantive[0];
    let bestScore = -Infinity;
    let anyRelevant = false;
    substantive.forEach((el, idx) => {
        const plain = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const rel = analyzeTitleBodyRelevance(plain, pageTitle);
        if (rel.isRelevant) anyRelevant = true;
        const score =
            computeTitleRelevanceBonus(plain, pageTitle) +
            (rel.totalTokens >= 3 && !rel.isRelevant ? -6000 : 0) +
            Math.min(plain.length, 2500) -
            idx * 150;
        if (score > bestScore) {
            bestScore = score;
            primaryEl = el;
        }
    });

    if (pageTitle && !anyRelevant) {
        return false;
    }

    for (const el of topLevelArticles) {
        if (el !== primaryEl) {
            el.remove();
        }
    }
    return true;
};

/**
 * Counts distinct top-level substantive article blocks inside an HTML snippet.
 * Used to detect poisoned multi-article / infinite-scroll scrapes (e.g. a `<main>`
 * wrapper concatenating 4 unrelated news stories under one headline).
 */
export const countArticleBlocks = (html: string | null | undefined): number => {
    if (!html || !/<article\b|newsArticle|news-details-content/i.test(html)) return 0;
    try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return countTopLevelArticleBlocksInElement(doc);
    } catch {
        return 0;
    }
};

export const hasMultipleArticleBlocks = (html: string | null | undefined): boolean =>
    countArticleBlocks(html) > 1;

export interface TitleBodyRelevance {
    totalTokens: number;
    matchedTokens: number;
    ratio: number;
    leadRatio: number;
    isRelevant: boolean;
}

/**
 * Evaluates whether an extracted article body actually belongs to the given headline.
 * Checks the body text itself (never masked by page <title>/og:title) and ignores
 * ubiquitous news filler words so an unrelated article on the same portal cannot pass.
 */
export const analyzeTitleBodyRelevance = (
    plainText: string | null | undefined,
    title: string | null | undefined
): TitleBodyRelevance => {
    if (!plainText || !title || plainText.trim().length < 100) {
        return { totalTokens: 0, matchedTokens: 0, ratio: 0, leadRatio: 0, isRelevant: true };
    }
    const tokens = extractTitleTokens(title);
    if (tokens.length === 0) {
        return { totalTokens: 0, matchedTokens: 0, ratio: 0, leadRatio: 0, isRelevant: true };
    }

    const lowerBody = normalizeBanglaText(plainText).toLowerCase();
    const lowerLead = lowerBody.slice(0, 900);
    let matches = 0;
    let leadMatches = 0;
    for (const token of tokens) {
        if (tokenMatchesBody(token, lowerBody)) {
            matches++;
            if (tokenMatchesBody(token, lowerLead)) {
                leadMatches++;
            }
        }
    }

    const ratio = matches / tokens.length;
    const leadRatio = leadMatches / tokens.length;
    const isLongLeadlessMismatch =
        plainText.trim().length > 2200 && leadMatches === 0 && ratio < 0.72;
    const isRelevant =
        tokens.length < 3
            ? true
            : isLongLeadlessMismatch
                ? false
                : tokens.length === 3
                    ? matches >= 1
                    : matches >= 2 && ratio >= 0.34;

    return {
        totalTokens: tokens.length,
        matchedTokens: matches,
        ratio,
        leadRatio,
        isRelevant,
    };
};

export const isBodyRelevantToTitle = (
    title: string | null | undefined,
    plainBody: string | null | undefined
): boolean => analyzeTitleBodyRelevance(plainBody, title).isRelevant;

// Compute keyword overlap bonus between article title and candidate body
// so real story bodies decisively outscore unrelated sidebars/infinite-scroll articles
const computeTitleRelevanceBonus = (plainText: string | null | undefined, title: string | null | undefined): number => {
    const rel = analyzeTitleBodyRelevance(plainText, title);
    if (rel.totalTokens === 0) return 0;
    return Math.round(rel.ratio * 3500 + rel.leadRatio * 1500);
};

// Score extraction candidates to pick the richest, cleanest, title-matched full article
const scoreCandidate = (candidate: ExtractedCandidate | null | undefined, pageTitle: string | null = null): number => {
    if (!candidate || !candidate.contentHtml) return -1;
    const plain = (candidate.content || stripTags(candidate.contentHtml)).trim();
    if (plain.length < 100) return -1;
    if (isFooterOrBoilerplate(plain)) return -1;

    // Cap length bonus tightly so a bloated 15k infinite-scroll/unrelated dump cannot beat a clean relevant article
    const effectiveLen = Math.min(plain.length, 4500);
    const pCount = (candidate.contentHtml.match(/<p[\s>]/gi) || []).length;
    const hasImages = /<img\s/i.test(candidate.contentHtml) ? 120 : 0;
    const effectiveTitle = pageTitle || candidate.title;
    const relevance = analyzeTitleBodyRelevance(plain, effectiveTitle);
    const relevanceBonus = computeTitleRelevanceBonus(plain, effectiveTitle);

    const strategyBonuses: Record<ExtractionStrategy, number> = {
        'readability': 300,
        'wp-rest': 280,
        'dom-selector': 250,
        'microdata': 240,
        'embedded-json': 220,
        'nuxt-remix': 210,
        'json-ld': 200,
        'heuristic-container': 120,
        'heuristic-paragraphs': 50,
    };
    const strategyBonus = strategyBonuses[candidate.strategy] || 0;

    // Heavily demote candidates whose body does not match the headline or wraps multiple articles
    const multiArticleCount = countArticleBlocks(candidate.contentHtml);
    if (relevance.totalTokens >= 3 && !relevance.isRelevant) {
        return Math.max(1, Math.min(plain.length, 250) + Math.round(strategyBonus * 0.25));
    }
    const multiArticlePenalty = multiArticleCount > 1 ? multiArticleCount * 2200 : 0;

    return Math.max(
        1,
        effectiveLen + Math.min(pCount, 25) * 40 + hasImages + strategyBonus + relevanceBonus - multiArticlePenalty
    );
};

// Utility to deduplicate images between lead image and content
const deduplicateImages = (html: string, leadImageUrl: string | null | undefined, sourceId?: string | null): string => {
    if (!html || !html.includes('<img')) return html;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    let modified = false;

    const getImageSignature = (imgUrl: string | null | undefined): string => {
        if (!imgUrl) return '';
        try {
            return imgUrl.split('?')[0].replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
        } catch {
            return imgUrl.toLowerCase();
        }
    };

    const getImageBasename = (sig: string): string => {
        const last = sig.split('/').pop() || '';
        return last.replace(/\.(jpe?g|png|webp|avif|gif)$/i, '');
    };

    const isPhotoCaptionNode = (el: Element | null | undefined): boolean => {
        if (!el || el.nodeType !== 1) return false;
        if (el.querySelector('img, video, audio, table')) return false;
        const tag = (el.tagName || '').toUpperCase();
        const cls = (el.getAttribute('class') || '').toLowerCase();
        if (tag === 'FIGCAPTION' || /caption|credit|photo-credit|img-cap|css-19g7urm/.test(cls)) {
            return true;
        }
        const txt = normalizeBanglaText(el.textContent);
        if (!txt || txt.length > 90) return false;
        return /^(?:ছবি|ফাইল\s*ছবি|প্রতীকী\s*ছবি|সংগৃহীত\s*ছবি|ফাইল\s*ফটো|photo|image|credit|file\s*photo)\s*:?/i.test(txt);
    };

    const leadSig = getImageSignature(leadImageUrl);
    const images = Array.from(doc.querySelectorAll('img'));

    images.forEach((img, index) => {
        if (!doc.body.contains(img)) return;

        const src = img.getAttribute('src');
        const dataSrc = img.getAttribute('data-src');
        const srcSig = getImageSignature(src);
        const dataSig = getImageSignature(dataSrc);

        const isBbcFirst = (sourceId === 'bbc-bangla' || sourceId === 'channel-i') && index === 0 && leadImageUrl;

        const leadBase = getImageBasename(leadSig);
        const srcBase = getImageBasename(srcSig);
        const sameAssetBasename = Boolean(
            index === 0 &&
            leadBase &&
            srcBase &&
            leadBase.length >= 12 &&
            leadBase === srcBase
        );

        const isMatch = (leadImageUrl && isBbcFirst) ||
            (leadSig && (srcSig === leadSig || dataSig === leadSig)) ||
            sameAssetBasename;

        if (isMatch) {
            const parent = img.closest('figure, picture, .image-container, .wp-block-image, .css-1qn0xuy, .story-element-image');
            if (parent && parent.classList.contains('qt-figure') && index > 0) {
                return;
            }

            const target = parent || img;
            const next = target.nextElementSibling;
            if (next && (next.classList.contains('css-19g7urm') || next.querySelector('.css-19g7urm') || isPhotoCaptionNode(next))) {
                next.remove();
            }
            target.remove();
            modified = true;
        }
    });

    return modified ? doc.body.innerHTML : html;
};

const PROMO_HREF_REGEX = /(news\.google\.com|whatsapp\.com\/channel|t\.me\/|youtube\.com\/(@|channel|c\/)|facebook\.com\/sharer|twitter\.com\/intent|play\.google\.com\/store|apps\.apple\.com|onelink\.to\/|doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google\.|[?&]utm_medium=(?:banner|display|cpc|ad|sponsored)(?:&|$))/i;
const PROMO_IMG_REGEX = /(google[-_ ]?news|follow[-_ ]?us|whatsapp[-_ ]?channel|subscribe[-_ ]?(now|btn|banner)|download[-_ ]?app|app[-_ ]?banner)/i;
const AD_IMG_ALT_REGEX = /^(?:বিজ্ঞাপন|advertisement|ad\s*banner|sponsored(?:\s+content)?|স্পন্সরড|ads?)$/i;
const AD_IMG_SRC_REGEX = /(?:\/(?:advertisements?|adverts?|ads|ad[-_](?:banners?|slots?|units?|creatives?|images?)|sponsored[-_]?ads?)\/|\/gdn[-_]|(?:^|[-_/])(?:300x250|728x90|320x50|320x100|160x600|300x600|970x90|970x250|468x60|250x250)(?:\.(?:gif|jpe?g|png|webp|svg)|[-_?]|$))/i;

// Headings that signal the end of the article body (everything from here onward is sidebar/footer noise)
const TRAILING_CUTOFF_REGEX = new RegExp(
    '^(?:' +
    [
        'জনপ্রি\u09DF\\s*খবর',
        'সর্বাধিক\\s*পঠিত',
        'সর্বশেষ(?:\\s*খবর)?',
        'সম্পর্কিত\\s*(?:বিষ\u09DF|সংবাদ|খবর)',
        'সংশ্লিষ্ট\\s*(?:বিষ\u09DF|সংবাদ|খবর)',
        'আর[োও]\\s*(?:সংবাদ|খবর)',
        'অন্যান্য\\s*খবর',
        'আর[োও]\\s*ভিডিও',
        'অ্যাপ\\s*ডাউনলোড\\s*করুন',
        'ফলো\\s*করুন',
        'ট্যাগ(?:সমূহ)?',
        'মন্তব্য(?:সমূহ)?',
        'related\\s*(?:news|topics|articles|stories|videos?)',
        'most\\s*read',
        'popular\\s*news',
        'latest\\s*news',
        'tags?',
        'comments?',
        'leave\\s*a\\s*comment',
    ].join('|') +
    ')\\s*:?$',
    'i'
);

const SOURCE_FOOTER_REGEX = /^(?:source|সূত্র)\s*:\s*https?:\/\//i;

// Inline or trailing "Read More" block headings
const READ_MORE_HEADING_REGEX = /^(?:আর[োও]\s*প\u09DCুন|এছা\u09DCাও\s*প\u09DCুন|আর[োও]\s*জানুন|আর[োও]\s*দেখুন|এই\s*বিষ\u09DFে\s*আর[োও]\s*প\u09DCুন|read\s*(?:more|also)|also\s*read|see\s*also)\s*:?$/i;

// Leading duplicate metadata lines (only checked at the very top of the extracted article)
const LEADING_META_REGEX = /^(?:(?:প্রকাশিত|প্রকাশ|আপডেট|হালনাগাদ|published|updated)\s*:|(?:নিজস্ব\s*প্রতিবেদক|স্টাফ\s*রিপোর্টার|অনলাইন\s*ডেস্ক|ডেস্ক\s*রিপোর্ট|বিশেষ\s*প্রতিনিধি|প্রতিনিধি)(?:\s*\|\|.*)?$|(?:ফাইল\s*ছবি|প্রতীকী\s*ছবি|সংগৃহীত\s*ছবি|ছবি\s*:\s*সংগৃহীত|ফাইল\s*ফটো)\.?$)/i;

const getNonLinkTextLength = (el: Element): number => {
    const total = normalizeBanglaText(el.textContent).length;
    if (total === 0) return 0;
    const linkLen = Array.from(el.querySelectorAll('a'))
        .reduce((sum, a) => sum + normalizeBanglaText(a.textContent).length, 0);
    return Math.max(0, total - linkLen);
};

const isLinkCardElement = (el: Element | null | undefined): boolean => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'A') return true;
    const links = el.querySelectorAll('a');
    if (links.length === 0) return false;

    const totalLen = normalizeBanglaText(el.textContent).length;
    const nonLinkLen = getNonLinkTextLength(el);

    // Pure image+link card or short headline link with no prose
    if (nonLinkLen <= 18 && (totalLen <= 220 || el.querySelector('img'))) {
        return true;
    }

    // List where almost all text is links
    if ((tag === 'UL' || tag === 'OL') && totalLen > 0 && nonLinkLen / totalLen < 0.2) {
        return true;
    }

    return false;
};

const removeIfEmptyWrapper = (el: Element | null, root: Element): void => {
    let curr = el;
    while (curr && curr !== root && curr.parentElement) {
        const text = normalizeBanglaText(curr.textContent);
        const hasMedia = Boolean(curr.querySelector('img, video, audio, table'));
        if (!text && !hasMedia) {
            const parent = curr.parentElement;
            curr.remove();
            curr = parent;
        } else {
            break;
        }
    }
};

// Semantic DOM cleaner: removes Google News/follow banners, inline "Read More" cards,
// trailing Popular/Latest/Related/Tag widgets, duplicate leading metadata, learned
// cross-article boilerplate, title echoes, inline noise, and non-prose edge chrome.
export const cleanArticleDom = (html: string, options: CleanArticleDomOptions = {}): string => {
    if (!html || typeof html !== 'string') return html;
    const {
        title = null,
        learnedHashes = null,
        learnedProfile = null,
        observations = null,
    } = options;

    const effectiveHashes = learnedProfile?.learnedHashes && learnedProfile.learnedHashes.size > 0
        ? (learnedHashes && learnedHashes.size > 0
            ? new Set([...learnedHashes, ...learnedProfile.learnedHashes])
            : learnedProfile.learnedHashes)
        : learnedHashes;
    const learnedSelectors = learnedProfile?.learnedSelectors ?? null;
    const learnedMediaUrls = learnedProfile?.learnedMediaUrls ?? null;
    const learnedPrefixes = learnedProfile?.learnedPrefixes ?? null;
    const learnedSuffixes = learnedProfile?.learnedSuffixes ?? null;
    const userNoisePatterns = learnedProfile?.userNoisePatterns ?? null;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const root = doc.body;
    if (!root) return html;

    const noteRemoved = observations
        ? (el: Element | null | undefined) => {
            if (!el) return;
            const selectors = extractElementNoiseSelectors(el);
            for (const s of selectors) observations.removedSelectors.push(s);
        }
        : undefined;

    const noteSuspect = observations
        ? (text: string) => {
            if (text) observations.suspectBlockTexts.push(text);
        }
        : undefined;

    // Collect pre-clean observations (in-body media URLs, fingerprintable text blocks, inline tag candidates)
    if (observations) {
        const blocks = extractFingerprintableBlocks(html);
        for (const b of blocks) observations.blockTexts.push(b);

        Array.from(root.querySelectorAll('img')).forEach((img) => {
            const normUrl = normalizeMediaUrlForLearning(img.getAttribute('src'));
            if (normUrl) observations.bodyMediaUrls.push(normUrl);
        });
    }

    // 0. Apply self-learned per-source unusual DOM selectors, recurring banner/promo images & user-added noise rules
    stripLearnedSelectorsFromRoot(root, learnedSelectors);
    stripLearnedMediaFromRoot(root, learnedMediaUrls);
    stripUserNoisePatternsFromRoot(root, userNoisePatterns);

    // 1. Remove Google News / social follow / app-download promo links & banners
    Array.from(root.querySelectorAll('a[href]')).forEach((a) => {
        const href = a.getAttribute('href') || '';
        if (PROMO_HREF_REGEX.test(href)) {
            const parent = a.parentElement;
            if (noteRemoved) noteRemoved(a);
            a.remove();
            removeIfEmptyWrapper(parent, root);
        }
    });

    Array.from(root.querySelectorAll('img')).forEach((img) => {
        if (!root.contains(img)) return;
        const src = img.getAttribute('src') || '';
        const srcset = img.getAttribute('srcset') || '';
        const alt = normalizeBanglaText(img.getAttribute('alt') || '');
        const titleAttr = normalizeBanglaText(img.getAttribute('title') || '');
        const combined = `${src} ${alt} ${titleAttr}`;
        const isPromoOrAd =
            PROMO_IMG_REGEX.test(combined) ||
            AD_IMG_ALT_REGEX.test(alt) ||
            AD_IMG_ALT_REGEX.test(titleAttr) ||
            AD_IMG_SRC_REGEX.test(src) ||
            AD_IMG_SRC_REGEX.test(srcset);
        if (isPromoOrAd) {
            const wrapper = img.closest('a, figure') || img;
            const parent = wrapper.parentElement;
            if (noteRemoved) {
                noteRemoved(img);
                noteRemoved(wrapper);
            }
            wrapper.remove();
            removeIfEmptyWrapper(parent, root);
        }
    });

    // 2. Remove trailing sidebar/footer sections (Popular, Latest, Related Topics, Tags, Source URL)
    const allElements = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6, p, div, span, strong, b, a, section, ul, ol'));
    for (const el of allElements) {
        if (!root.contains(el)) continue;
        // Skip large wrapper elements that contain multiple real paragraphs
        if (el.querySelectorAll('p').length > 2) continue;

        const text = normalizeBanglaText(el.textContent);
        if (!text || text.length > 140) continue;

        if (SOURCE_FOOTER_REGEX.test(text)) {
            const parent = el.parentElement;
            el.remove();
            removeIfEmptyWrapper(parent, root);
            continue;
        }

        if (TRAILING_CUTOFF_REGEX.test(text)) {
            // Walk up to the highest block where this heading is the start of the block
            let cutoffNode = el;
            while (
                cutoffNode.parentElement &&
                cutoffNode.parentElement !== root &&
                normalizeBanglaText(cutoffNode.parentElement.textContent).startsWith(text) &&
                cutoffNode.parentElement.querySelectorAll('p').length <= 1
            ) {
                cutoffNode = cutoffNode.parentElement;
            }

            // Remove cutoffNode and all following siblings inside its parent
            let sibling = cutoffNode.nextSibling;
            while (sibling) {
                const next = sibling.nextSibling;
                sibling.remove();
                sibling = next;
            }
            const parent = cutoffNode.parentElement;
            cutoffNode.remove();
            removeIfEmptyWrapper(parent, root);
        }
    }

    // 3. Remove inline or trailing "আরো পড়ুন" / "Read More" card widgets
    const readMoreCandidates = Array.from(root.querySelectorAll('h2, h3, h4, h5, h6, p, div, span, strong, b'));
    for (const el of readMoreCandidates) {
        if (!root.contains(el)) continue;
        const text = normalizeBanglaText(el.textContent);
        if (!text || text.length > 50 || !READ_MORE_HEADING_REGEX.test(text)) continue;

        // If inside a dedicated link-heavy card container, remove the whole container
        const cardContainer = el.closest('aside, section, blockquote, div');
        if (cardContainer && cardContainer !== root && root.contains(cardContainer)) {
            const containerNonLink = getNonLinkTextLength(cardContainer);
            const containerTotal = normalizeBanglaText(cardContainer.textContent).length;
            const hasSubstantialProse = Array.from(cardContainer.querySelectorAll('p'))
                .some((p) => getNonLinkTextLength(p) > 90);

            if (!hasSubstantialProse && containerTotal > 0 && containerNonLink / containerTotal < 0.55) {
                const parent = cardContainer.parentElement;
                if (noteRemoved) noteRemoved(cardContainer);
                cardContainer.remove();
                removeIfEmptyWrapper(parent, root);
                continue;
            }
        }

        // Otherwise, remove this heading + all immediately following link-card siblings until prose resumes
        let next = el.nextElementSibling;
        while (next && isLinkCardElement(next)) {
            const following = next.nextElementSibling;
            next.remove();
            next = following;
        }
        const parent = el.parentElement;
        el.remove();
        removeIfEmptyWrapper(parent, root);
    }

    // 4. Remove pure tag/related-link lists (<ul>/<ol> where every <li> is just a link)
    Array.from(root.querySelectorAll('ul, ol')).forEach((list) => {
        if (!root.contains(list)) return;
        const items = Array.from(list.querySelectorAll('li'));
        if (items.length === 0) return;
        const allItemsAreLinks = items.every((li) => {
            const hasLink = Boolean(li.querySelector('a'));
            return hasLink && getNonLinkTextLength(li) <= 12;
        });
        if (allItemsAreLinks) {
            const parent = list.parentElement;
            list.remove();
            removeIfEmptyWrapper(parent, root);
        }
    });

    // 5. Remove duplicate leading metadata lines & orphan photo captions at the very top of the body
    const topBlocks = Array.from(root.querySelectorAll('p, div, span, h2, h3, h4, figcaption')).slice(0, 8);
    let proseSeen = false;
    for (const block of topBlocks) {
        if (!root.contains(block)) continue;
        // Skip wrapper divs that contain multiple paragraphs
        if (block.tagName === 'DIV' && block.querySelectorAll('p, div').length > 0) continue;

        const text = normalizeBanglaText(block.textContent);
        if (!text) continue;

        if (text.length > 110 && !LEADING_META_REGEX.test(text)) {
            proseSeen = true;
            break;
        }
        if (proseSeen) break;

        const isBylineWithPipes = text.includes('||') && text.length <= 80;
        const isOrphanCaption = LEADING_META_REGEX.test(text) && !block.querySelector('img');

        if (isOrphanCaption || isBylineWithPipes) {
            const parent = block.parentElement;
            block.remove();
            removeIfEmptyWrapper(parent, root);
        }
    }

    // 6. Remove broken/empty <img> tags, orphaned <figure>/<figcaption> without media,
    //    and standalone "ছবি: ..." / "Photo: ..." credit lines that have no photo above them
    Array.from(root.querySelectorAll('img')).forEach((img) => {
        const src = (img.getAttribute('src') || '').trim();
        const srcset = (img.getAttribute('srcset') || '').trim();
        if ((!src && !srcset) || src.startsWith('data:')) {
            img.remove();
        }
    });

    Array.from(root.querySelectorAll('figure')).forEach((fig) => {
        if (!root.contains(fig)) return;
        const hasMedia = Boolean(fig.querySelector('img[src], img[srcset], video, audio, table'));
        if (!hasMedia) {
            const parent = fig.parentElement;
            fig.remove();
            removeIfEmptyWrapper(parent, root);
        }
    });

    Array.from(root.querySelectorAll('figcaption')).forEach((cap) => {
        if (!root.contains(cap)) return;
        const fig = cap.closest('figure');
        if (!fig || !fig.querySelector('img[src], img[srcset], video, audio')) {
            const parent = cap.parentElement;
            cap.remove();
            removeIfEmptyWrapper(parent, root);
        }
    });

    const ORPHAN_PHOTO_CREDIT_REGEX = /^(?:ছবি\s*:\s*\S|ফাইল\s*ছবি|প্রতীকী\s*ছবি|সংগৃহীত\s*ছবি|ফাইল\s*ফটো|(?:photo|image|picture)\s*:\s*\S|file\s*photo)/i;
    Array.from(root.querySelectorAll('p, div, span')).forEach((el) => {
        if (!root.contains(el)) return;
        if (el.querySelector('img, video, audio, table, p, figure')) return;
        const text = normalizeBanglaText(el.textContent);
        if (!text || text.length > 90 || !ORPHAN_PHOTO_CREDIT_REGEX.test(text)) return;

        // Keep if inside a <figure> with an image, or immediately preceded by a <figure>/<img>
        if (el.closest('figure')?.querySelector('img[src], img[srcset]')) return;
        const prev = el.previousElementSibling;
        const prevHasImg = Boolean(prev && (prev.tagName === 'IMG' || prev.tagName === 'FIGURE' || prev.querySelector('img[src], img[srcset]')));
        if (prevHasImg) return;

        // If the immediately preceding sibling is a short non-sentence caption label (e.g. person's name right above "ছবি: ফেসবুক"),
        // and IT also has no photo above it, remove that orphaned label too.
        if (prev && !prev.querySelector('img, video, audio, table, p, figure')) {
            const prevText = normalizeBanglaText(prev.textContent);
            const prevPrev = prev.previousElementSibling;
            const prevPrevHasImg = Boolean(prevPrev && (prevPrev.tagName === 'IMG' || prevPrev.tagName === 'FIGURE' || prevPrev.querySelector('img[src], img[srcset]')));
            if (prevText && prevText.length <= 60 && !/[।.?!]$/.test(prevText) && !prevPrevHasImg) {
                prev.remove();
            }
        }

        const parent = el.parentElement;
        el.remove();
        removeIfEmptyWrapper(parent, root);
    });

    // 7. Intelligent block-level news vs. non-news classifier (strips mastheads,
    //    imprints, contact/phone/fax/email footers, learned source boilerplate & promo clusters)
    stripBoilerplateBlocksFromRoot(root, {
        learnedHashes: effectiveHashes,
        onRemovedElement: noteRemoved,
        onSuspectBlock: noteSuspect,
    });

    // 8. Main prose island trimmer (prunes leading/trailing low-prose chrome outside the story)
    trimToMainProseIsland(root, {
        onRemovedElement: noteRemoved,
        onSuspectBlock: noteSuspect,
    });

    // 9. Title-echo & duplicate paragraph deduplication
    deduplicateBlocksInRoot(root, { title });

    // Observe inline leading prefix / trailing signature candidates before inline surgery
    if (observations) {
        const inlineCandidates = extractInlinePatternCandidates(root);
        for (const p of inlineCandidates.prefixes) observations.inlinePrefixCandidates.push(p);
        for (const s of inlineCandidates.suffixes) observations.inlineSuffixCandidates.push(s);
    }

    // 10. Surgical inline noise cleanup (glued reporter initials, inline Read More tails, learned tags, datelines)
    cleanInlineNoiseInRoot(root, { learnedPrefixes, learnedSuffixes });

    // 11. Final sweep of empty wrapper elements
    Array.from(root.querySelectorAll('p, div, figure, section, span')).forEach((el) => {
        if (!root.contains(el)) return;
        if (!normalizeBanglaText(el.textContent) && !el.querySelector('img, video, audio, table, br')) {
            el.remove();
        }
    });

    return root.innerHTML;
};

// Strategy 6: Microdata ([itemprop="articleBody"])
const extractMicrodataArticle = (doc: Document, url?: string | null): ExtractedCandidate | null => {
    const bodyEl = doc.querySelector('[itemprop="articleBody"], [property="articleBody"]');
    if (!bodyEl) return null;
    const clone = bodyEl.cloneNode(true) as HTMLElement;
    normalizeDomUrlsAndImages(clone, url || '');
    const html = clone.innerHTML.trim();
    const text = normalizeBanglaText(clone.textContent);
    if (text.length < 120) return null;
    const titleEl = doc.querySelector('[itemprop="headline"]');
    const bylineEl = doc.querySelector('[itemprop="author"]');
    return {
        strategy: 'microdata',
        content: text,
        contentHtml: html,
        title: titleEl ? normalizeBanglaText(titleEl.textContent) || null : null,
        byline: bylineEl ? normalizeBanglaText(bylineEl.textContent) || null : null,
    };
};

// Strategy 7: Nuxt 3 (#__NUXT_DATA__) & Remix (window.__remixContext) embedded SPA payloads
const extractNuxtOrRemixArticle = (
    doc: Document,
    url?: string | null,
    pageTitle: string | null = null
): ExtractedCandidate | null => {
    const collectLongHtmlOrText = (node: unknown, out: string[], depth = 0): void => {
        if (depth > 8 || node == null) return;
        if (typeof node === 'string') {
            const trimmed = node.trim();
            if (trimmed.length >= 160 && (/<p[\s>]/i.test(trimmed) || trimmed.split(/\s+/).length >= 25)) {
                // Skip JS/CSS blobs
                if (!/^\s*(function|var |const |let |import |@media|\{[\s\S]*\})/.test(trimmed)) {
                    out.push(trimmed);
                }
            }
            return;
        }
        if (Array.isArray(node)) {
            for (const item of node.slice(0, 300)) {
                collectLongHtmlOrText(item, out, depth + 1);
            }
            return;
        }
        if (typeof node === 'object') {
            const rec = node as Record<string, unknown>;
            for (const key of Object.keys(rec)) {
                if (/^(body|content|articleBody|description|html|details|story|text|paragraphs)$/i.test(key)) {
                    collectLongHtmlOrText(rec[key], out, depth + 1);
                } else if (depth < 4) {
                    collectLongHtmlOrText(rec[key], out, depth + 1);
                }
            }
        }
    };

    const chunks: string[] = [];

    const nuxtScript = doc.querySelector('script#__NUXT_DATA__');
    if (nuxtScript?.textContent) {
        try {
            const parsed = JSON.parse(nuxtScript.textContent);
            collectLongHtmlOrText(parsed, chunks);
        } catch {
            // ignore malformed Nuxt payload
        }
    }

    if (chunks.length === 0) {
        const scripts = Array.from(doc.querySelectorAll('script:not([src])'));
        for (const script of scripts) {
            const raw = script.textContent || '';
            const remixMatch = raw.match(/window\.__remixContext\s*=\s*(\{[\s\S]*?\});/);
            if (remixMatch?.[1]) {
                try {
                    const parsed = JSON.parse(remixMatch[1]);
                    collectLongHtmlOrText(parsed, chunks);
                } catch {
                    // ignore
                }
            }
        }
    }

    if (chunks.length === 0) return null;

    // Score unique chunks by title relevance (avoid picking a longer unrelated related-article payload)
    const unique = Array.from(new Set(chunks));
    let bestChunk = '';
    let bestScore = -1;
    for (const chunk of unique) {
        const plainChunk = stripTags(chunk);
        if (plainChunk.length < 150 || isFooterOrBoilerplate(plainChunk)) continue;
        const relevance = analyzeTitleBodyRelevance(plainChunk, pageTitle);
        const irrelevantPenalty = relevance.totalTokens >= 3 && !relevance.isRelevant ? -6000 : 0;
        const score = computeTitleRelevanceBonus(plainChunk, pageTitle) * 2 + irrelevantPenalty + Math.min(plainChunk.length, 2500);
        if (score > bestScore) {
            bestScore = score;
            bestChunk = chunk;
        }
    }
    if (!bestChunk) return null;

    const hasHtmlTags = /<(p|div|br|h[2-6])\b/i.test(bestChunk);
    const contentHtml = hasHtmlTags
        ? bestChunk
        : bestChunk
            .split(/\n{2,}/)
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p) => `<p>${escapeHtml(p)}</p>`)
            .join('');

    const tempDoc = new DOMParser().parseFromString(`<div>${contentHtml}</div>`, 'text/html');
    const wrapper = tempDoc.body.firstElementChild as HTMLElement | null;
    if (wrapper) normalizeDomUrlsAndImages(wrapper, url || '');
    const normalizedHtml = wrapper ? wrapper.innerHTML : contentHtml;
    const plain = normalizeBanglaText(wrapper ? wrapper.textContent : stripTags(contentHtml));

    if (plain.length < 150) return null;
    return {
        strategy: 'nuxt-remix',
        content: plain,
        contentHtml: normalizedHtml,
    };
};

// Detect same-origin pagination "next page" URL for multi-page articles
export const extractNextPageUrl = (doc: Document, currentUrl?: string | null): string | null => {
    if (!currentUrl) return null;
    const candidates: Array<string | null> = [
        doc.querySelector('link[rel="next"]')?.getAttribute('href') || null,
        doc.querySelector('a[rel="next"]')?.getAttribute('href') || null,
        doc.querySelector('.pagination a.next, .page-links a.next, nav.pagination a[aria-label*="Next" i]')?.getAttribute('href') || null,
    ];

    let baseHost = '';
    let basePath = '';
    try {
        const parsed = new URL(currentUrl);
        baseHost = parsed.hostname;
        basePath = parsed.pathname.replace(/\/$/, '');
    } catch {
        return null;
    }

    for (const rawHref of candidates) {
        if (!rawHref) continue;
        const resolved = resolveUrl(rawHref, currentUrl);
        if (!resolved || resolved === currentUrl) continue;
        try {
            const nextUrl = new URL(resolved);
            if (nextUrl.hostname !== baseHost) continue;
            // Must look like a paginated continuation of the same article (not a different story)
            const nextPath = nextUrl.pathname.replace(/\/$/, '');
            const isSameArticlePage =
                nextPath.startsWith(basePath) ||
                /[?&](page|p|paged)=\d+/i.test(nextUrl.search) ||
                /\/page\/\d+$/i.test(nextPath);
            if (isSameArticlePage) {
                return resolved;
            }
        } catch {
            // ignore
        }
    }
    return null;
};

// WordPress REST API single-post extractor (works cleanly on WordPress-based news portals)
export const tryWordPressSinglePostApi = async (
    url: string,
    signal?: AbortSignal,
    fetcher?: (targetUrl: string, fetchSignal?: AbortSignal) => Promise<string | null>,
    learningOptions?: {
        sourceId?: string | null;
        learnedProfile?: LearnedCleanerProfile | null;
        recordFingerprints?: boolean;
    }
): Promise<ScrapedArticleResult | null> => {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split('/').filter(Boolean);
        const rawSlug = segments[segments.length - 1];
        if (!rawSlug || rawSlug.length < 3 || /\.(html?|php|aspx?|xml|json)$/i.test(rawSlug)) {
            return null;
        }
        const slug = encodeURIComponent(decodeURIComponent(rawSlug));
        const apiUrl = `${parsed.origin}/wp-json/wp/v2/posts?slug=${slug}&_embed=1`;

        const jsonText = fetcher
            ? await fetcher(apiUrl, signal)
            : await fetchResilientText(apiUrl, {
                signal,
                timeoutMs: 5500,
                proxyTimeoutMs: 5000,
                accept: 'application/json',
                validate: (text) => text.trim().startsWith('['),
                retries: 0,
            });
        if (!jsonText) return null;

        const posts = JSON.parse(jsonText) as Array<{
            title?: { rendered?: string };
            content?: { rendered?: string };
            date?: string;
            _embedded?: {
                'wp:featuredmedia'?: Array<{ source_url?: string }>;
                author?: Array<{ name?: string }>;
            };
        }>;
        const post = Array.isArray(posts) ? posts[0] : null;
        const renderedHtml = post?.content?.rendered;
        if (!renderedHtml || renderedHtml.length < 120) return null;

        const effectiveSourceId = learningOptions?.sourceId || normalizeHostname(url) || null;
        const shouldRecord = Boolean(learningOptions?.recordFingerprints && effectiveSourceId);
        const observations = shouldRecord ? createEmptyCleanerObservation() : null;

        const cleanedHtml = formatArticleHtmlForReadability(cleanArticleDom(renderedHtml, {
            title: post?.title?.rendered ? stripTags(post.title.rendered) : null,
            learnedProfile: learningOptions?.learnedProfile ?? null,
            observations,
        }));
        if (shouldRecord && effectiveSourceId && observations) {
            recordCleanerObservations(effectiveSourceId, url, observations).catch(() => {});
        }
        const plain = stripTags(cleanedHtml);
        if (plain.length < 120) return null;

        return {
            content: plain,
            contentHtml: cleanedHtml,
            image: post?._embedded?.['wp:featuredmedia']?.[0]?.source_url || null,
            title: post?.title?.rendered ? stripTags(post.title.rendered) : null,
            byline: post?._embedded?.author?.[0]?.name || null,
            publishedTime: post?.date || null,
            strategy: 'wp-rest',
        };
    } catch {
        return null;
    }
};

// Pure HTML -> Article extraction pipeline (exported for direct unit testing)
export const extractArticleFromHtml = async (
    html: string | null | undefined,
    url?: string | null,
    sourceId?: string | null,
    options: ExtractArticleOptions = {}
): Promise<ExtractArticleResult | null> => {
    if (!html) return null;
    const {
        expectedTitle = null,
        finalUrl = null,
        preferredSelector = null,
        learnedHashes = null,
        learnedProfile = null,
        recordFingerprints = false,
    } = options;
    const effectiveHashes = learnedProfile?.learnedHashes && learnedProfile.learnedHashes.size > 0
        ? (learnedHashes && learnedHashes.size > 0
            ? new Set([...learnedHashes, ...learnedProfile.learnedHashes])
            : learnedProfile.learnedHashes)
        : learnedHashes;

    // Parse HTML once and reuse across read-only extractors; clone only for mutating extractors
    const parser = new DOMParser();
    const metaDoc = parser.parseFromString(html, 'text/html');
    const effectiveUrl = resolveDocumentBaseUrl(metaDoc, url, finalUrl) || finalUrl || url;
    const meta = extractPageMetadata(metaDoc, effectiveUrl);
    const referenceTitle = expectedTitle || meta.title || null;

    const candidates: ExtractedCandidate[] = [];

    const readabilityResult = await extractReadabilityArticle(metaDoc.cloneNode(true) as Document, effectiveUrl, referenceTitle);
    if (readabilityResult) candidates.push(readabilityResult);

    const domResult = extractDomSelectorArticle(metaDoc.cloneNode(true) as Document, effectiveUrl, sourceId, referenceTitle, preferredSelector);
    if (domResult) candidates.push(domResult);

    const microdataResult = extractMicrodataArticle(metaDoc, effectiveUrl);
    if (microdataResult) candidates.push(microdataResult);

    const jsonLdResult = extractJsonLdArticleBody(metaDoc, effectiveUrl, referenceTitle);
    if (jsonLdResult) candidates.push(jsonLdResult);

    const embeddedJsonResult = extractEmbeddedJsonArticle(metaDoc, effectiveUrl, referenceTitle);
    if (embeddedJsonResult) candidates.push(embeddedJsonResult);

    const nuxtRemixResult = extractNuxtOrRemixArticle(metaDoc, effectiveUrl, referenceTitle);
    if (nuxtRemixResult) candidates.push(nuxtRemixResult);

    const heuristicResult = extractHeuristicArticle(metaDoc.cloneNode(true) as Document, effectiveUrl, referenceTitle);
    if (heuristicResult) candidates.push(heuristicResult);

    if (candidates.length === 0) {
        return { ampUrl: meta.ampUrl, meta, best: null };
    }

    const validCandidates = candidates.filter((c) => scoreCandidate(c, referenceTitle) > 0);
    if (validCandidates.length === 0) {
        return { ampUrl: meta.ampUrl, meta, best: null };
    }

    validCandidates.sort((a, b) => scoreCandidate(b, referenceTitle) - scoreCandidate(a, referenceTitle));

    const effectiveSourceId = sourceId || normalizeHostname(url) || null;
    const shouldRecord = Boolean(recordFingerprints && effectiveSourceId && url);

    let fallbackBest: ScrapedArticleResult | null = null;

    for (const candidate of validCandidates) {
        const leadImage = meta.leadImage || candidate.image || null;
        const deduplicatedHtml = deduplicateImages(candidate.contentHtml, leadImage, sourceId);
        const articleTitle = expectedTitle || candidate.title || meta.title || null;
        const observations = shouldRecord ? createEmptyCleanerObservation() : null;

        const cleanedHtml = cleanArticleDom(
            postProcessContent(deduplicatedHtml, sourceId),
            {
                title: articleTitle,
                learnedHashes: effectiveHashes,
                learnedProfile,
                observations,
            }
        );

        const processedHtml = formatArticleHtmlForReadability(cleanedHtml);
        const cleanText = stripTags(processedHtml) || candidate.content;

        if (isFooterOrBoilerplate(cleanText, { learnedHashes: effectiveHashes }) || cleanText.length < 100) {
            continue;
        }

        const hasMultiArticleWrapper = hasMultipleArticleBlocks(processedHtml);
        const isRelevant = !hasMultiArticleWrapper && (!referenceTitle || isBodyRelevantToTitle(referenceTitle, cleanText));
        const resultObj: ScrapedArticleResult & { matchedSelector?: string | null } = {
            content: cleanText,
            contentHtml: processedHtml,
            image: leadImage,
            title: candidate.title || meta.title || null,
            byline: candidate.byline || meta.byline || null,
            publishedTime: meta.publishedTime || null,
            strategy: candidate.strategy,
            ...(candidate.matchedSelector ? { matchedSelector: candidate.matchedSelector } : {}),
        };

        if (isRelevant) {
            // Record all cleaner observations (block fingerprints, unusual/suspect blocks, removed DOM
            // selectors, recurring in-body media, inline tags) into SQLite so the cleaner improves every load
            if (shouldRecord && effectiveSourceId && url && observations) {
                recordCleanerObservations(effectiveSourceId, url, observations).catch(() => {});
            }
            return {
                ampUrl: meta.ampUrl,
                meta,
                best: resultObj,
            };
        }

        // Only allow an unverified fallback when caller did NOT provide an explicit expectedTitle
        if (!expectedTitle && !fallbackBest) {
            fallbackBest = resultObj;
        }
    }

    return {
        ampUrl: meta.ampUrl,
        meta,
        best: fallbackBest,
    };
};

// Last-resort headless-rendered HTML fallback via Jina Reader for JS-only SPAs & Cloudflare-gated pages
const fetchRenderedReaderHtml = async (url: string, signal?: AbortSignal): Promise<string | null> => {
    if (!url || signal?.aborted) return null;
    const readerUrl = `https://r.jina.ai/${url}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
        const headers = {
            'X-Return-Format': 'html',
            'Accept': 'text/html, */*',
        };

        let response: Response;
        if (
            typeof window !== 'undefined' &&
            (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
        ) {
            const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
            response = await tauriFetch(readerUrl, { method: 'GET', headers, signal: controller.signal });
        } else {
            const fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function')
                ? window.fetch.bind(window)
                : globalThis.fetch;
            if (typeof fetchFn !== 'function') return null;
            response = await fetchFn(readerUrl, { headers, signal: controller.signal });
        }

        if (!response?.ok) return null;
        const html = await response.text();
        return html && html.length > 500 ? html : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onAbort);
    }
};

export const scrapeArticle = async (
    rawUrl: string | null | undefined,
    sourceId?: string | null,
    options: ScrapeArticleOptions = {}
): Promise<ScrapedArticleResult | null> => {
    if (!rawUrl || isNonArticleMediaUrl(rawUrl)) return null;
    const { expectedTitle = null, signal, fetcher, renderedFetcher } = options;

    let url = rawUrl;
    if (isGoogleNewsArticleUrl(url)) {
        const resolved = await resolveGoogleNewsUrl(url, { signal });
        if (!resolved || isNonArticleMediaUrl(resolved)) {
            return null;
        }
        url = resolved;
    }

    const cacheKey = `${sourceId || ''}::${url}`;

    if (!fetcher && inFlightScrapes.has(cacheKey)) {
        return inFlightScrapes.get(cacheKey)!;
    }

    const correlationId = logger.generateCorrelationId('scrape');
    const log = logger.createChildLogger({ correlationId, url, sourceId: sourceId ?? undefined });
    log.info('Starting article scrape');

    const fetchHtmlWithMeta = async (
        targetUrl: string,
        fetchSignal?: AbortSignal
    ): Promise<{ text: string | null; finalUrl: string | null }> => {
        if (fetcher) {
            const text = await fetcher(targetUrl, fetchSignal);
            return { text, finalUrl: targetUrl };
        }
        const res = await fetchResilientTextWithMeta(targetUrl, {
            signal: fetchSignal,
            correlationId,
            timeoutMs: 9000,
            proxyTimeoutMs: 7000,
            validate: isValidHtmlPayload,
        });
        return { text: res.text, finalUrl: res.finalUrl ?? null };
    };

    const work = (async (): Promise<ScrapedArticleResult | null> => {
        try {
            console.log(`📄 Scraping: ${url}`);
            // Load complete cross-article self-learned cleaner profile for this source (0ms when cached)
            const effectiveSourceId = sourceId || normalizeHostname(url) || null;
            const learnedProfile = effectiveSourceId
                ? await getLearnedCleanerProfile(effectiveSourceId).catch(() => null)
                : null;
            const domainProfile = !fetcher
                ? await getDomainScraperProfile(url).catch(() => null)
                : null;
            const extractOpts: ExtractArticleOptions = {
                expectedTitle,
                preferredSelector: domainProfile?.preferredSelector ?? null,
                learnedProfile,
                recordFingerprints: Boolean(effectiveSourceId && !fetcher),
            };

            let best: (ScrapedArticleResult & { matchedSelector?: string | null }) | null = null;
            let primary: ExtractArticleResult | null = null;
            let effectivePageUrl = url;
            let usedWebview = false;

            // Fast-path: if adaptive profile learned this domain needs Tauri WebView rendering (or user verified it), try it first on desktop
            if (!fetcher && (domainProfile?.requiresWebview || isHostVerifiedInWebview(url)) && isTauriDesktop() && !signal?.aborted) {
                const webviewHtml = await (renderedFetcher || scrapeRenderedHtml)(url, signal);
                if (webviewHtml && !signal?.aborted) {
                    const renderedExtracted = await extractArticleFromHtml(webviewHtml, url, sourceId, extractOpts);
                    if (renderedExtracted?.best && renderedExtracted.best.content.length >= 220) {
                        best = renderedExtracted.best;
                        usedWebview = true;
                    }
                }
            }

            const htmlMeta = !best ? await fetchHtmlWithMeta(url, signal) : { text: null, finalUrl: null };
            const html = htmlMeta.text;
            if (htmlMeta.finalUrl) {
                effectivePageUrl = htmlMeta.finalUrl;
            }
            if (signal?.aborted) return null;

            if (html) {
                primary = await extractArticleFromHtml(html, url, sourceId, {
                    ...extractOpts,
                    finalUrl: htmlMeta.finalUrl,
                });
                if (signal?.aborted) return null;
                best = primary?.best || null;

                // Multi-page article stitching (follow up to 2 same-origin rel="next" pages)
                if (best && best.content.length >= 150) {
                    const visitedPages = new Set<string>([url, effectivePageUrl]);
                    let pageDoc = new DOMParser().parseFromString(html, 'text/html');
                    let nextUrl = extractNextPageUrl(pageDoc, effectivePageUrl);
                    let extraPages = 0;

                    while (nextUrl && !visitedPages.has(nextUrl) && extraPages < 2 && !signal?.aborted) {
                        visitedPages.add(nextUrl);
                        const nextMeta = await fetchHtmlWithMeta(nextUrl, signal);
                        if (!nextMeta.text || signal?.aborted) break;
                        const nextEffectiveUrl = nextMeta.finalUrl || nextUrl;
                        visitedPages.add(nextEffectiveUrl);
                        const nextExtracted = await extractArticleFromHtml(nextMeta.text, nextUrl, sourceId, {
                            expectedTitle,
                            finalUrl: nextMeta.finalUrl,
                            preferredSelector: domainProfile?.preferredSelector ?? null,
                            learnedProfile,
                            recordFingerprints: false,
                        });
                        if (nextExtracted?.best && nextExtracted.best.content.length >= 100) {
                            best = {
                                ...best,
                                content: `${best.content}\n\n${nextExtracted.best.content}`,
                                contentHtml: `${best.contentHtml}\n${nextExtracted.best.contentHtml}`,
                            };
                        }
                        pageDoc = new DOMParser().parseFromString(nextMeta.text, 'text/html');
                        nextUrl = extractNextPageUrl(pageDoc, nextEffectiveUrl);
                        extraPages += 1;
                    }
                }
            }

            // Automatic AMP fallback if primary extraction is missing or suspiciously thin (< 350 chars)
            if ((!best || best.content.length < 350) && primary?.ampUrl && primary.ampUrl !== url && primary.ampUrl !== effectivePageUrl) {
                console.log(`⚡ Primary content thin/missing, trying AMP URL: ${primary.ampUrl}`);
                const ampMeta = await fetchHtmlWithMeta(primary.ampUrl, signal);
                if (ampMeta.text && !signal?.aborted) {
                    const ampExtracted = await extractArticleFromHtml(ampMeta.text, primary.ampUrl, sourceId, {
                        ...extractOpts,
                        finalUrl: ampMeta.finalUrl,
                    });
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

            // WordPress REST API fallback when HTML looks like WP or extraction is thin/missing
            const looksLikeWp = Boolean(html && /wp-content|wp-includes|wp-json/i.test(html));
            if ((!best || best.content.length < 280) && (looksLikeWp || domainProfile?.preferredStrategy === 'wp-rest') && !signal?.aborted) {
                const wpResult = await tryWordPressSinglePostApi(effectivePageUrl, signal, fetcher, {
                    sourceId: effectiveSourceId,
                    learnedProfile,
                    recordFingerprints: Boolean(effectiveSourceId && !fetcher),
                });
                if (wpResult && (!best || wpResult.content.length > best.content.length)) {
                    best = {
                        ...wpResult,
                        image: wpResult.image || best?.image || primary?.meta?.leadImage || null,
                        title: wpResult.title || best?.title || primary?.meta?.title || null,
                        byline: wpResult.byline || best?.byline || primary?.meta?.byline || null,
                    };
                }
            }

            // Last-resort rendered-HTML fallback for JS-only SPAs:
            // 1. On Tauri desktop, tries hidden off-screen WebView first (no external service needed)
            // 2. Falls back to Jina Reader in browser mode (or if hidden WebView fails)
            const allowRenderedFallback = !fetcher || Boolean(renderedFetcher);
            if ((!best || best.content.length < 220) && allowRenderedFallback && !signal?.aborted) {
                console.log(`🌐 Falling back to rendered-HTML reader for: ${effectivePageUrl}`);
                let renderedHtml: string | null = null;
                if (renderedFetcher) {
                    renderedHtml = await renderedFetcher(effectivePageUrl, signal);
                } else {
                    if (isTauriDesktop() && !usedWebview) {
                        renderedHtml = await scrapeRenderedHtml(effectivePageUrl, signal);
                        if (renderedHtml) usedWebview = true;
                    }
                    if (!renderedHtml && !signal?.aborted) {
                        renderedHtml = await fetchRenderedReaderHtml(effectivePageUrl, signal);
                    }
                }

                if (renderedHtml && !signal?.aborted) {
                    const renderedExtracted = await extractArticleFromHtml(renderedHtml, effectivePageUrl, sourceId, extractOpts);
                    if (renderedExtracted?.best && (!best || renderedExtracted.best.content.length > best.content.length)) {
                        best = {
                            ...renderedExtracted.best,
                            image: renderedExtracted.best.image || best?.image || primary?.meta?.leadImage || null,
                            title: renderedExtracted.best.title || best?.title || primary?.meta?.title || null,
                            byline: renderedExtracted.best.byline || best?.byline || primary?.meta?.byline || null,
                        };
                    }
                }
            }

            if (best && best.content.length >= 100) {
                if (!fetcher) {
                    recordDomainScraperOutcome(effectivePageUrl, {
                        success: true,
                        strategy: best.strategy,
                        selector: best.matchedSelector ?? null,
                        usedWebview,
                    }).catch(() => {});
                }
                const { matchedSelector: _ignoredSelector, ...cleanResult } = best;
                return cleanResult;
            }

            if (!fetcher) {
                recordDomainScraperOutcome(effectivePageUrl, { success: false }).catch(() => {});
            }
            return null;
        } catch (error) {
            if (!(error instanceof Error && error.name === 'AbortError')) {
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

export interface VerifiedArticleScrapeResult {
    article: ScrapedArticleResult | null;
    cancelled: boolean;
    error: string | null;
}

/**
 * Opens an interactive Tauri verification WebView for a Cloudflare-protected article URL,
 * waits for the user to pass the check, then extracts the full article from the rendered HTML.
 */
export const scrapeArticleWithVerification = async (
    rawUrl: string,
    sourceId: string | null = null,
    options: Pick<ScrapeArticleOptions, 'signal' | 'expectedTitle'> = {}
): Promise<VerifiedArticleScrapeResult> => {
    const { signal, expectedTitle = '' } = options;
    if (!rawUrl || signal?.aborted) {
        return { article: null, cancelled: false, error: 'অবৈধ আর্টিকেল লিংক।' };
    }

    let url = rawUrl;
    if (isGoogleNewsArticleUrl(url)) {
        const resolved = await resolveGoogleNewsUrl(url, { signal }).catch(() => null);
        if (resolved) url = resolved;
    }

    const verified = await verifyAndScrapeHtml(url, signal);
    if (!verified.html) {
        return {
            article: null,
            cancelled: verified.cancelled,
            error: verified.error,
        };
    }

    const effectiveSourceId = sourceId || normalizeHostname(url) || null;
    const learnedProfile = effectiveSourceId
        ? await getLearnedCleanerProfile(effectiveSourceId).catch(() => null)
        : null;

    const extracted = await extractArticleFromHtml(verified.html, url, sourceId, {
        expectedTitle,
        learnedProfile,
        recordFingerprints: Boolean(effectiveSourceId),
    });

    const best = extracted?.best ?? null;
    if (best && best.content.length >= 100) {
        recordDomainScraperOutcome(url, {
            success: true,
            strategy: best.strategy,
            usedWebview: true,
        }).catch(() => {});
        return { article: best, cancelled: false, error: null };
    }

    return {
        article: null,
        cancelled: false,
        error: 'যাচাইকরণ সম্পন্ন হয়েছে, কিন্তু এই পেজ থেকে মূল সংবাদ বের করা যায়নি।',
    };
};
