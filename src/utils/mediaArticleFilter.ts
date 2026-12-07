/**
 * Detects video-only, reel/bytes, photo-gallery, podcast, and bare-URL-only items
 * (such as Prothom Alo `/video/...` + `admin-prothomalo-video.chorki.net/v1/bytes/...`)
 * that do not have scrapable written news article content, so they are neither
 * ingested into feeds nor shown in the reader.
 */

const NON_ARTICLE_MEDIA_PATH_REGEX =
    /^\/(?:(?:video|videos|video-gallery|video-news|reel|reels|short|shorts|bytes|multimedia\/video|photo|photos|photo-gallery|photogallery|photo-story|gallery|podcast|podcasts|audio|live-tv|epaper|web-stories)(?:\/|$))/i;

const NON_ARTICLE_MEDIA_SEGMENT_REGEX =
    /\/(?:video|videos|video-gallery|video-news|reels|shorts|bytes|multimedia\/video|photo-gallery|photogallery|photo-story|web-stories|live-tv)\//i;

const MEDIA_ONLY_HOST_REGEX =
    /(?:^|\.)(?:chorki\.net|chorkicdn\.com|youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|tiktok\.com)$/i;

const SOCIAL_VIDEO_URL_REGEX =
    /^https?:\/\/(?:www\.|m\.)?(?:facebook\.com\/(?:watch|reel|videos)|instagram\.com\/(?:reel|reels|tv))\b/i;

const DIRECT_MEDIA_EXT_REGEX = /\.(?:mp4|m3u8|mpd|webm|mov|mkv|avi|mp3|wav|m4a|ogg)(?:[?#]|$)/i;

const BARE_URL_LINE_REGEX = /^https?:\/\/\S+$/i;

const VIDEO_API_OR_EMBED_URL_REGEX =
    /https?:\/\/(?:[\w.-]*(?:chorki\.net|chorkicdn\.com|youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|tiktok\.com)\S*|\S+\.(?:mp4|m3u8|mpd|webm)(?:\?\S*)?)/gi;

/**
 * Returns true if the URL points to a video-only, reel/bytes, photo-gallery,
 * podcast, or other non-article media page that cannot be scraped as readable text.
 */
export function isNonArticleMediaUrl(rawUrl: string | null | undefined): boolean {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;

    if (SOCIAL_VIDEO_URL_REGEX.test(trimmed) || DIRECT_MEDIA_EXT_REGEX.test(trimmed)) {
        return true;
    }

    try {
        const parsed = new URL(trimmed);
        const hostname = parsed.hostname.toLowerCase();
        const pathname = parsed.pathname || '/';

        if (MEDIA_ONLY_HOST_REGEX.test(hostname)) {
            return true;
        }
        if (NON_ARTICLE_MEDIA_PATH_REGEX.test(pathname) || NON_ARTICLE_MEDIA_SEGMENT_REGEX.test(pathname)) {
            return true;
        }
        return false;
    } catch {
        // Fallback for relative paths
        return NON_ARTICLE_MEDIA_PATH_REGEX.test(trimmed) || NON_ARTICLE_MEDIA_SEGMENT_REGEX.test(trimmed);
    }
}

/**
 * Returns true if the text consists solely of one or more bare HTTP(S) URLs
 * (for example, Prothom Alo's `<figure>https://admin-prothomalo-video.chorki.net/v1/bytes/...</figure>`).
 */
export function isBareUrlOnlyContent(text: string | null | undefined): boolean {
    if (!text || typeof text !== 'string') return false;
    const trimmed = text.trim();
    if (!trimmed) return false;

    const lines = trimmed
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean);

    return lines.length > 0 && lines.every((token) => BARE_URL_LINE_REGEX.test(token));
}

/**
 * Strips standalone video/embed API URLs (e.g., `admin-prothomalo-video.chorki.net/v1/bytes/...`)
 * from extracted RSS text so raw backend URLs never render as article prose.
 */
export function stripStandaloneMediaUrls(text: string | null | undefined): string {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(VIDEO_API_OR_EMBED_URL_REGEX, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export interface MediaFilterCandidate {
    link?: string | null;
    content?: string | null;
    shortContent?: string | null;
    contentHtml?: string | null;
}

const GOOGLE_NEWS_REDIRECT_PATH_REGEX = /^\/(?:rss\/)?(?:articles|read)\//i;

/**
 * Returns true if the URL is an unresolved Google News redirect wrapper
 * (`https://news.google.com/rss/articles/...`, `/articles/...`, or `/read/...`)
 * which only renders a Google News logo and JS redirect shell instead of readable news.
 */
export function isUnresolvedGoogleNewsUrl(rawUrl: string | null | undefined): boolean {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    try {
        const parsed = new URL(trimmed);
        return (
            parsed.hostname.toLowerCase() === 'news.google.com' &&
            GOOGLE_NEWS_REDIRECT_PATH_REGEX.test(parsed.pathname)
        );
    } catch {
        return false;
    }
}

/**
 * Returns true if an article is an unscrapable video/media-only item
 * or an unresolved Google News redirect stub without scraped full article HTML.
 */
export function isUnscrapableMediaArticle(article: MediaFilterCandidate | null | undefined): boolean {
    if (!article) return false;

    if (isNonArticleMediaUrl(article.link)) {
        return true;
    }

    const content = (article.content || '').trim();
    const shortContent = (article.shortContent || '').trim();
    const hasHtml = Boolean(article.contentHtml && article.contentHtml.trim().length > 0);

    if (isUnresolvedGoogleNewsUrl(article.link) && !hasHtml) {
        return true;
    }

    if (!hasHtml && content && isBareUrlOnlyContent(content)) {
        return true;
    }

    if (!hasHtml && !content && shortContent && isBareUrlOnlyContent(shortContent)) {
        return true;
    }

    return false;
}
