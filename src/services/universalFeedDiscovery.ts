import {
    fetchResilientText,
    createAbortError,
    resolveUrl,
} from './scraperHttp';
import { getSmartCategory } from '../utils/textAnalysis';
import {
    isBareUrlOnlyContent,
    isNonArticleMediaUrl,
    stripStandaloneMediaUrls,
} from '../utils/mediaArticleFilter';
import {
    parsePublicationDate,
    extractDateFromUrl,
    isWithinDateRange,
} from '../utils/dateUtils';
import type { NewsArticle, NewsSource } from '../types';

export interface UniversalFeedOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    allowOld?: boolean;
    maxAgeDays?: number;
}

const stripHtmlTags = (html: string | null | undefined): string => {
    if (!html) return '';
    return String(html)
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/\s+/g, ' ')
        .trim();
};

const makeStableId = (sourceId: string, link: string): string => {
    let hash = 0;
    const str = `${sourceId}::${link}`;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    return `${sourceId}-${Math.abs(hash).toString(36)}`;
};

/**
 * Parses a JSON Feed 1.0 / 1.1 document into NewsArticle items.
 */
export function parseJsonFeed(
    jsonText: string,
    source: Pick<NewsSource, 'id' | 'name' | 'color' | 'homepage' | 'url'>,
    options: { allowOld?: boolean; maxAgeDays?: number } = {}
): NewsArticle[] {
    if (!jsonText) return [];
    let data: {
        items?: Array<{
            id?: string;
            url?: string;
            external_url?: string;
            title?: string;
            content_html?: string;
            content_text?: string;
            summary?: string;
            image?: string;
            banner_image?: string;
            date_published?: string;
            date_modified?: string;
            tags?: string[];
        }>;
    };
    try {
        data = JSON.parse(jsonText);
    } catch {
        return [];
    }

    if (!Array.isArray(data?.items) || data.items.length === 0) return [];

    const results: NewsArticle[] = [];
    for (const item of data.items.slice(0, 30)) {
        const link = resolveUrl(item.url || item.external_url, source.homepage || source.url);
        const title = stripHtmlTags(item.title);
        if (!link || !title || title.length < 6 || isNonArticleMediaUrl(link)) continue;

        const contentHtml = item.content_html || '';
        const rawContent = stripHtmlTags(item.content_text || item.summary || contentHtml);
        if (isBareUrlOnlyContent(rawContent)) continue;
        const content = stripStandaloneMediaUrls(rawContent) || title;
        const rawDate = item.date_published || item.date_modified || '';
        const parsedDate = parsePublicationDate(rawDate) || extractDateFromUrl(link);
        if (!options.allowOld && parsedDate && !isWithinDateRange(parsedDate, undefined, options.maxAgeDays)) continue;
        const pubDate = rawDate || (parsedDate ? parsedDate.toISOString() : new Date().toISOString());
        const isDateUnknown = !parsedDate;
        const image = resolveUrl(item.image || item.banner_image, link) || '';
        const category = getSmartCategory(`${title} ${content}`);

        results.push({
            id: makeStableId(source.id, link),
            title,
            link,
            pubDate,
            isDateUnknown,
            content,
            contentHtml: contentHtml || undefined,
            image,
            source: source.name,
            sourceId: source.id,
            sourceColor: source.color,
            category,
        });
    }
    return results;
}

/**
 * Parses WordPress REST API `/wp-json/wp/v2/posts?_embed=1` JSON into NewsArticle items.
 */
export function parseWordPressPostsJson(
    jsonText: string,
    source: Pick<NewsSource, 'id' | 'name' | 'color' | 'homepage' | 'url'>,
    options: { allowOld?: boolean; maxAgeDays?: number } = {}
): NewsArticle[] {
    if (!jsonText) return [];
    let posts: Array<{
        id?: number;
        link?: string;
        date_gmt?: string;
        date?: string;
        title?: { rendered?: string };
        excerpt?: { rendered?: string };
        content?: { rendered?: string };
        _embedded?: {
            'wp:featuredmedia'?: Array<{ source_url?: string }>;
        };
    }>;
    try {
        posts = JSON.parse(jsonText);
    } catch {
        return [];
    }

    if (!Array.isArray(posts) || posts.length === 0) return [];

    const results: NewsArticle[] = [];
    for (const post of posts.slice(0, 30)) {
        const link = resolveUrl(post.link, source.homepage || source.url);
        const title = stripHtmlTags(post.title?.rendered);
        if (!link || !title || title.length < 6 || isNonArticleMediaUrl(link)) continue;

        const contentHtml = post.content?.rendered || '';
        const rawContent = stripHtmlTags(post.content?.rendered || post.excerpt?.rendered);
        if (isBareUrlOnlyContent(rawContent)) continue;
        const content = stripStandaloneMediaUrls(rawContent) || title;
        const rawDate = post.date_gmt ? `${post.date_gmt.replace(/Z?$/, 'Z')}` : (post.date || '');
        const parsedDate = parsePublicationDate(rawDate) || extractDateFromUrl(link);
        if (!options.allowOld && parsedDate && !isWithinDateRange(parsedDate, undefined, options.maxAgeDays)) continue;
        const pubDate = rawDate || (parsedDate ? parsedDate.toISOString() : new Date().toISOString());
        const isDateUnknown = !parsedDate;
        const image = resolveUrl(post._embedded?.['wp:featuredmedia']?.[0]?.source_url, link) || '';
        const category = getSmartCategory(`${title} ${content}`);

        results.push({
            id: makeStableId(source.id, link),
            title,
            link,
            pubDate,
            isDateUnknown,
            content,
            contentHtml: contentHtml || undefined,
            image,
            source: source.name,
            sourceId: source.id,
            sourceColor: source.color,
            category,
        });
    }
    return results;
}

/**
 * Parses Google News Sitemap or XML Sitemap `<urlset>` documents into NewsArticle items.
 */
export function parseNewsSitemapXml(
    xmlText: string,
    source: Pick<NewsSource, 'id' | 'name' | 'color' | 'homepage' | 'url'>,
    options: { allowOld?: boolean; maxAgeDays?: number } = {}
): NewsArticle[] {
    if (!xmlText || !/<urlset\b/i.test(xmlText)) return [];

    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'text/xml');
    const urlNodes = Array.from(doc.getElementsByTagName('url'));
    if (urlNodes.length === 0) return [];

    const getTagText = (parent: Element, localNames: string[]): string => {
        for (const name of localNames) {
            const direct = parent.getElementsByTagName(name)[0]?.textContent?.trim();
            if (direct) return direct;
            const ns = parent.getElementsByTagNameNS('*', name)[0]?.textContent?.trim();
            if (ns) return ns;
        }
        return '';
    };

    const results: NewsArticle[] = [];
    for (const node of urlNodes.slice(0, 40)) {
        const link = resolveUrl(getTagText(node, ['loc']), source.homepage || source.url);
        if (!link || isNonArticleMediaUrl(link)) continue;

        let title = stripHtmlTags(getTagText(node, ['news:title', 'title', 'image:caption', 'caption']));
        if (!title) {
            // Only use URL slug fallback if it looks like a readable news slug (at least 3 words)
            try {
                const seg = decodeURIComponent(new URL(link).pathname.split('/').filter(Boolean).pop() || '');
                const cleaned = seg.replace(/\.(html?|php)$/i, '').replace(/[-_]+/g, ' ').trim();
                if (cleaned.split(/\s+/).length >= 3 && cleaned.length >= 16) {
                    title = cleaned;
                }
            } catch {
                // ignore
            }
        }
        if (!title || title.length < 6) continue;

        const rawDate = getTagText(node, ['news:publication_date', 'publication_date', 'lastmod']);
        const parsedDate = parsePublicationDate(rawDate) || extractDateFromUrl(link);
        if (!options.allowOld && parsedDate && !isWithinDateRange(parsedDate, undefined, options.maxAgeDays)) continue;
        const pubDate = rawDate || (parsedDate ? parsedDate.toISOString() : new Date().toISOString());
        const isDateUnknown = !parsedDate;
        const image = resolveUrl(getTagText(node, ['image:loc']), link) || '';
        const category = getSmartCategory(title);

        results.push({
            id: makeStableId(source.id, link),
            title,
            link,
            pubDate,
            isDateUnknown,
            content: title,
            image,
            source: source.name,
            sourceId: source.id,
            sourceColor: source.color,
            category,
        });
    }
    return results;
}

/**
 * Fetches articles from a site's WordPress REST API (`/wp-json/wp/v2/posts?_embed=1`).
 */
export async function fetchWordPressFeed(
    origin: string,
    source: Pick<NewsSource, 'id' | 'name' | 'color' | 'homepage' | 'url'>,
    options: UniversalFeedOptions = {}
): Promise<{ apiUrl: string; items: NewsArticle[] } | null> {
    if (options.signal?.aborted) throw createAbortError();
    const apiUrl = `${origin.replace(/\/$/, '')}/wp-json/wp/v2/posts?_embed=1&per_page=20`;
    const text = await fetchResilientText(apiUrl, {
        signal: options.signal,
        timeoutMs: options.timeoutMs || 6000,
        accept: 'application/json',
        validate: (payload) => payload.trim().startsWith('[') && payload.includes('"link"'),
        retries: 0,
        fetchImpl: options.fetchImpl,
    });
    if (!text) return null;
    const items = parseWordPressPostsJson(text, source, { allowOld: options.allowOld, maxAgeDays: options.maxAgeDays });
    return items.length > 0 ? { apiUrl, items } : null;
}

/**
 * Extracts child sitemap URLs from a `<sitemapindex>` XML document, prioritizing
 * news/daily sitemaps and the newest `<lastmod>` / filename dates first.
 */
export function parseSitemapIndexXml(xmlText: string, baseUrl?: string | null): string[] {
    if (!xmlText || !/<sitemapindex\b/i.test(xmlText)) return [];

    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'text/xml');
    const sitemapNodes = Array.from(doc.getElementsByTagName('sitemap'));
    if (sitemapNodes.length === 0) return [];

    const entries: Array<{ url: string; priority: number; timestamp: number }> = [];
    for (const node of sitemapNodes) {
        const rawLoc = node.getElementsByTagName('loc')[0]?.textContent?.trim();
        const loc = resolveUrl(rawLoc, baseUrl);
        if (!loc) continue;
        // Skip static/section/archive-year index files when hunting fresh news articles
        if (/(static-pages|section|category|tag|author|archive)\b/i.test(loc)) continue;

        const rawMod = node.getElementsByTagName('lastmod')[0]?.textContent?.trim() || '';
        let timestamp = rawMod ? Date.parse(rawMod) : NaN;
        if (!Number.isFinite(timestamp)) {
            const dateMatch = loc.match(/(20\d{2})[-_](\d{2})[-_](\d{2})/);
            timestamp = dateMatch ? Date.parse(`${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T00:00:00Z`) : 0;
        }
        const priority = /news/i.test(loc) ? 3 : /daily|post|article|story/i.test(loc) ? 2 : 1;
        entries.push({ url: loc, priority, timestamp });
    }

    entries.sort((a, b) => {
        if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
        return b.priority - a.priority;
    });
    return entries.map((e) => e.url);
}

/**
 * Discovers and parses Google News Sitemaps (and `<sitemapindex>` daily sitemaps)
 * from `robots.txt` and common paths.
 */
export async function fetchNewsSitemapFeed(
    origin: string,
    source: Pick<NewsSource, 'id' | 'name' | 'color' | 'homepage' | 'url'>,
    options: UniversalFeedOptions = {}
): Promise<{ sitemapUrl: string; items: NewsArticle[] } | null> {
    if (options.signal?.aborted) throw createAbortError();
    const cleanOrigin = origin.replace(/\/$/, '');
    const robotsNewsMaps: string[] = [];
    const robotsOtherMaps: string[] = [];

    // Check robots.txt first so declared sitemaps take priority over blind guesses
    try {
        const robotsTxt = await fetchResilientText(`${cleanOrigin}/robots.txt`, {
            signal: options.signal,
            timeoutMs: 3500,
            accept: 'text/plain, */*',
            validate: (payload) => /user-agent|sitemap/i.test(payload),
            retries: 0,
            fetchImpl: options.fetchImpl,
        });
        if (robotsTxt) {
            const matches = robotsTxt.matchAll(/^\s*Sitemap:\s*(https?:\/\/\S+)/gim);
            for (const m of matches) {
                const smUrl = m[1].trim();
                if (/news/i.test(smUrl)) robotsNewsMaps.push(smUrl);
                else if (!/\/(19|20)\d{2}\.xml$/i.test(smUrl)) robotsOtherMaps.push(smUrl);
            }
        }
    } catch (err) {
        if (options.signal?.aborted) throw err;
    }

    const candidates = new Set<string>([
        ...robotsNewsMaps,
        `${cleanOrigin}/news_sitemap.xml`,
        `${cleanOrigin}/news-sitemap.xml`,
        `${cleanOrigin}/sitemap_news.xml`,
        `${cleanOrigin}/google-news-sitemap.xml`,
        ...robotsOtherMaps.slice(0, 2),
        `${cleanOrigin}/sitemap.xml`,
    ]);

    const visited = new Set<string>();
    const queue = Array.from(candidates).slice(0, 7);

    while (queue.length > 0 && visited.size < 8) {
        if (options.signal?.aborted) throw createAbortError();
        const sitemapUrl = queue.shift()!;
        if (visited.has(sitemapUrl)) continue;
        visited.add(sitemapUrl);

        const xml = await fetchResilientText(sitemapUrl, {
            signal: options.signal,
            timeoutMs: options.timeoutMs || 5000,
            accept: 'application/xml, text/xml, */*',
            validate: (payload) => /<(urlset|sitemapindex)\b/i.test(payload),
            retries: 0,
            fetchImpl: options.fetchImpl,
        });
        if (!xml) continue;

        if (/<sitemapindex\b/i.test(xml)) {
            const children = parseSitemapIndexXml(xml, sitemapUrl).slice(0, 2);
            // Check newest child sitemaps immediately ahead of remaining guesses
            queue.unshift(...children.filter((c) => !visited.has(c)));
            continue;
        }

        const items = parseNewsSitemapXml(xml, source, { allowOld: options.allowOld, maxAgeDays: options.maxAgeDays });
        if (items.length > 0) {
            return { sitemapUrl, items };
        }
    }

    return null;
}
