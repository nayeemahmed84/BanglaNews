import { describe, expect, it } from 'vitest';
import {
    isBareUrlOnlyContent,
    isNonArticleMediaUrl,
    isUnresolvedGoogleNewsUrl,
    isUnscrapableMediaArticle,
    stripStandaloneMediaUrls,
} from './mediaArticleFilter';
import { parseFeedXml } from '../services/newsService';

describe('mediaArticleFilter — filtering unscrapable video/bytes/media-only items', () => {
    it('identifies video, reels, shorts, bytes, photo-gallery, and media-only hosts', () => {
        expect(isNonArticleMediaUrl('https://www.prothomalo.com/video/bangladesh/zqlw5qhs3z')).toBe(true);
        expect(isNonArticleMediaUrl('https://admin-prothomalo-video.chorki.net/v1/bytes/ken-lal-hze-gel')).toBe(true);
        expect(isNonArticleMediaUrl('https://example.com/reels/12345')).toBe(true);
        expect(isNonArticleMediaUrl('https://example.com/shorts/abc')).toBe(true);
        expect(isNonArticleMediaUrl('https://example.com/photo-gallery/rain')).toBe(true);
        expect(isNonArticleMediaUrl('https://www.youtube.com/watch?v=abc123')).toBe(true);
        expect(isNonArticleMediaUrl('https://bytes-video.chorkicdn.com/test/master.m3u8')).toBe(true);

        // Regular written news articles must NOT be filtered
        expect(isNonArticleMediaUrl('https://www.prothomalo.com/world/middle-east/abc123')).toBe(false);
        expect(isNonArticleMediaUrl('https://www.prothomalo.com/sports/cricket/xyz789')).toBe(false);
        expect(isNonArticleMediaUrl('https://www.thedailystar.net/news/bangladesh/article-123')).toBe(false);
    });

    it('detects bare-URL-only content and strips standalone Chorki/video URLs from mixed text', () => {
        expect(
            isBareUrlOnlyContent('https://admin-prothomalo-video.chorki.net/v1/bytes/ken-lal-hze-gel-iraner-hrmuj-dweeper-smudrer-pani')
        ).toBe(true);
        expect(isBareUrlOnlyContent('ইরানের হরমুজ দ্বীপের সমুদ্রের পানি লাল হয়ে গেছে।')).toBe(false);

        expect(
            stripStandaloneMediaUrls(
                'মূল প্রতিবেদন এখানে।\nhttps://admin-prothomalo-video.chorki.net/v1/bytes/sample-video'
            )
        ).toBe('মূল প্রতিবেদন এখানে।');
    });

    it('detects unscrapable media articles by link or bare-URL content', () => {
        expect(
            isUnscrapableMediaArticle({
                link: 'https://www.prothomalo.com/world/some-story',
                content: 'https://admin-prothomalo-video.chorki.net/v1/bytes/ken-lal-hze-gel',
            })
        ).toBe(true);

        expect(
            isUnscrapableMediaArticle({
                link: 'https://www.prothomalo.com/video/world/abc',
                content: 'সংক্ষিপ্ত বিবরণ',
            })
        ).toBe(true);

        expect(
            isUnscrapableMediaArticle({
                link: 'https://www.prothomalo.com/world/some-story',
                content: 'ইরানের হরমুজ দ্বীপের সমুদ্রের পানি লাল হওয়ার বৈজ্ঞানিক ব্যাখ্যা।',
            })
        ).toBe(false);
    });

    it('filters unresolved Google News redirect stubs unless full scraped HTML exists', () => {
        expect(isUnresolvedGoogleNewsUrl('https://news.google.com/rss/articles/CBMiAbc123?oc=5')).toBe(true);
        expect(isUnresolvedGoogleNewsUrl('https://news.google.com/articles/CBMiAbc123')).toBe(true);
        expect(isUnresolvedGoogleNewsUrl('https://www.somoynews.tv/news/2026-12-07/story')).toBe(false);

        expect(
            isUnscrapableMediaArticle({
                link: 'https://news.google.com/rss/articles/CBMiAbc123?oc=5',
                content: 'রাতের সময় | রাত ৯টা | ০৭ ডিসেম্বর ২০২৬',
            })
        ).toBe(true);

        expect(
            isUnscrapableMediaArticle({
                link: 'https://news.google.com/rss/articles/CBMiAbc123?oc=5',
                content: 'বিস্তারিত',
                contentHtml: '<p>পূর্ণাঙ্গ সংবাদ প্রতিবেদন এখানে রয়েছে।</p>',
            })
        ).toBe(false);
    });

    it('drops Prothom Alo /video/ and Chorki bytes bare-URL items during RSS parseFeedXml while keeping real articles', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
          <channel>
            <item>
              <title>কেন লাল হয়ে গেল ইরানের হরমুজ দ্বীপের সমুদ্রের পানি?</title>
              <link>https://www.prothomalo.com/video/world/abc123</link>
              <pubDate>${new Date().toUTCString()}</pubDate>
              <content:encoded><![CDATA[<figure>https://admin-prothomalo-video.chorki.net/v1/bytes/ken-lal-hze-gel-iraner-hrmuj-dweeper-smudrer-pani</figure>]]></content:encoded>
            </item>
            <item>
              <title>আরেকটি বাইটস ভিডিও লিংক</title>
              <link>https://www.prothomalo.com/world/bytes-only-story</link>
              <pubDate>${new Date().toUTCString()}</pubDate>
              <content:encoded><![CDATA[<figure>https://admin-prothomalo-video.chorki.net/v1/bytes/only-url</figure>]]></content:encoded>
            </item>
            <item>
              <title>বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়</title>
              <link>https://www.prothomalo.com/sports/cricket/real-story</link>
              <pubDate>${new Date().toUTCString()}</pubDate>
              <description>ঢাকায় অনুষ্ঠিত ম্যাচে বাংলাদেশ ক্রিকেট দল দারুণ পারফরম্যান্স করেছে।</description>
            </item>
          </channel>
        </rss>`;

        const items = parseFeedXml(xml, {
            id: 'prothom-alo',
            name: 'প্রথম আলো',
            color: '#d32f2f',
            url: 'https://www.prothomalo.com/feed/',
            homepage: 'https://www.prothomalo.com',
        });

        expect(items).toHaveLength(1);
        expect(items[0].link).toBe('https://www.prothomalo.com/sports/cricket/real-story');
        expect(items[0].title).toBe('বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়');
    });
});
