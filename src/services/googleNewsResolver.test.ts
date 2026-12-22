import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    decodeLegacyGoogleNewsToken,
    extractGoogleNewsArticleId,
    isGoogleNewsArticleUrl,
    parseBatchExecuteDecodedUrl,
    resetGoogleNewsResolverCache,
    resolveGoogleNewsUrl,
} from './googleNewsResolver';

const makeResponse = (body: string, status = 200) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        text: async () => body,
    }) as unknown as Response;

describe('googleNewsResolver', () => {
    beforeEach(() => {
        resetGoogleNewsResolverCache();
    });

    it('identifies Google News article URLs and extracts article IDs', () => {
        expect(isGoogleNewsArticleUrl('https://news.google.com/rss/articles/CBMiTestToken123?oc=5')).toBe(true);
        expect(isGoogleNewsArticleUrl('https://news.google.com/articles/CBMiTestToken123')).toBe(true);
        expect(isGoogleNewsArticleUrl('https://news.google.com/read/CBMiTestToken123')).toBe(true);
        expect(isGoogleNewsArticleUrl('https://www.prothomalo.com/bangladesh/story-1')).toBe(false);
        expect(isGoogleNewsArticleUrl('https://news.google.com/rss/search?q=somoynews.tv')).toBe(false);

        expect(
            extractGoogleNewsArticleId('https://news.google.com/rss/articles/CBMiTestToken123?oc=5')
        ).toBe('CBMiTestToken123');
    });

    it('decodes legacy base64 protobuf Google News tokens offline', () => {
        const target = 'https://www.example.com/news/2026/story-1';
        const raw = `\x08\x13\x22${String.fromCharCode(target.length)}${target}`;
        const token = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

        expect(decodeLegacyGoogleNewsToken(token)).toBe(target);
    });

    it('returns null from offline legacy decoder for modern AU_yqL tokens', () => {
        const modernRaw = `\x08\x13\x22\x10AU_yqLTestTokenPayload`;
        const token = btoa(modernRaw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

        expect(decodeLegacyGoogleNewsToken(token)).toBeNull();
    });

    it('parses decoded publisher URL from DotsSplashUi batchexecute response', () => {
        const rpcResponse = `)]}'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https://somoynews.com.bd/news/sports/8ae255eed2a0\\",1]",null,null,null,"generic"]]`;
        expect(parseBatchExecuteDecodedUrl(rpcResponse)).toBe(
            'https://somoynews.com.bd/news/sports/8ae255eed2a0'
        );

        const escapedRpc = `)]}'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https:\\\\/\\\\/portal.com.bd\\\\/news\\\\/1\\u003fa\\u003d1\\u0026b\\u003d2\\",1]",null,null,null,"generic"]]`;
        expect(parseBatchExecuteDecodedUrl(escapedRpc)).toBe(
            'https://portal.com.bd/news/1?a=1&b=2'
        );
    });

    it('resolves modern AU_yqL Google News URLs via batchexecute RPC', async () => {
        const modernRaw = `\x08\x13\x22\x10AU_yqLTestTokenPayload`;
        const token = btoa(modernRaw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const googleUrl = `https://news.google.com/rss/articles/${token}?oc=5`;

        const fetchImpl = vi.fn(async (reqUrl: string | URL | Request, init?: RequestInit) => {
            const u = String(reqUrl);
            if (u.includes('news.google.com/articles/')) {
                return makeResponse(
                    '<html><body><c-wiz data-n-a-sg="sig_abc123" data-n-a-ts="1796664464"></c-wiz></body></html>'
                );
            }
            if (u.includes('DotsSplashUi/data/batchexecute') && init?.method === 'POST') {
                return makeResponse(
                    `)]}'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https://portal.com.bd/news/national/123\\",1]",null,null,null,"generic"]]`
                );
            }
            return makeResponse('Not found', 404);
        }) as unknown as typeof fetch;

        const resolved = await resolveGoogleNewsUrl(googleUrl, { fetchImpl });
        expect(resolved).toBe('https://portal.com.bd/news/national/123');
    });

    it('returns null when batchexecute fails or signature is missing', async () => {
        const modernRaw = `\x08\x13\x22\x10AU_yqLBrokenToken`;
        const token = btoa(modernRaw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const googleUrl = `https://news.google.com/rss/articles/${token}?oc=5`;

        const fetchImpl = vi.fn(async () => makeResponse('<html><body>No sig</body></html>')) as unknown as typeof fetch;

        const resolved = await resolveGoogleNewsUrl(googleUrl, { fetchImpl });
        expect(resolved).toBeNull();
    });
});
