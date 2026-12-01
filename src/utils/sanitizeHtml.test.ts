import { describe, it, expect } from 'vitest';
import { sanitizeArticleHtml, sanitizeArticleHtmlResult } from './sanitizeHtml';

describe('sanitizeArticleHtml', () => {
    it('strips executable elements such as script, iframe, object, and svg', () => {
        const dirty = `
            <p>Safe text</p>
            <script>alert("xss")</script>
            <iframe src="https://evil.example/frame"></iframe>
            <object data="https://evil.example/obj"></object>
            <svg onload="alert(1)"><script>alert(2)</script></svg>
        `;
        const clean = sanitizeArticleHtml(dirty);
        expect(clean).toContain('<p>Safe text</p>');
        expect(clean).not.toContain('<script');
        expect(clean).not.toContain('<iframe');
        expect(clean).not.toContain('<object');
        expect(clean).not.toContain('<svg');
        expect(clean).not.toContain('alert(');
    });

    it('strips event handler attributes and inline styles', () => {
        const dirty = '<p onclick="alert(1)" onmouseover="steal()" style="background:url(javascript:alert(1))">Paragraph</p>';
        const clean = sanitizeArticleHtml(dirty);
        expect(clean).toContain('Paragraph');
        expect(clean).not.toContain('onclick');
        expect(clean).not.toContain('onmouseover');
        expect(clean).not.toContain('style=');
    });

    it('blocks unsafe link protocols while preserving safe links', () => {
        const dirty = `
            <a href="javascript:alert(1)">Bad JS</a>
            <a href="data:text/html,<script>alert(1)</script>">Bad Data</a>
            <a href="vbscript:msgbox(1)">Bad VBS</a>
            <a href="https://example.com/news" target="_blank">Good Link</a>
        `;
        const clean = sanitizeArticleHtml(dirty);
        expect(clean).not.toContain('javascript:');
        expect(clean).not.toContain('data:text/html');
        expect(clean).not.toContain('vbscript:');
        expect(clean).toContain('href="https://example.com/news"');
        expect(clean).toContain('rel="noopener noreferrer"');
    });

    it('sanitizes image attributes and preserves safe figures and captions', () => {
        const dirty = `
            <figure>
                <img src="https://cdn.example.com/photo.jpg" srcset="https://cdn.example.com/safe.jpg 2x" alt="Photo" loading="lazy" decoding="async" onerror="alert(1)" data-track="123" />
                <img src="javascript:alert(1)" srcset="javascript:alert(2) 1x" alt="Unsafe" />
                <figcaption>Caption text</figcaption>
            </figure>
        `;
        const clean = sanitizeArticleHtml(dirty);
        expect(clean).toContain('<figure>');
        expect(clean).toContain('<figcaption>Caption text</figcaption>');
        expect(clean).toContain('src="https://cdn.example.com/photo.jpg"');
        expect(clean).toContain('loading="lazy"');
        expect(clean).toContain('decoding="async"');
        expect(clean).not.toContain('onerror');
        expect(clean).not.toContain('data-track');
        expect(clean).not.toContain('javascript:');
        expect(clean).toContain('srcset="https://cdn.example.com/safe.jpg 2x"');
    });

    it('never returns raw HTML when the sanitizer throws or is unavailable', () => {
        const dirty = '<p>Hello</p><script>alert(1)</script>';
        const failingPurifier = {
            sanitize: () => {
                throw new Error('sanitizer failure');
            }
        };

        const result = sanitizeArticleHtmlResult(dirty, { purifier: failingPurifier });
        expect(result.ok).toBe(false);
        expect(result.html).toBe('');
        expect(result.error).toBeInstanceOf(Error);
    });
});
