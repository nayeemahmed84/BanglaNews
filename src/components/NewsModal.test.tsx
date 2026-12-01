import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import NewsModal from './NewsModal';
import * as sanitizeModule from '../utils/sanitizeHtml';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers.js';

vi.mock('../services/articleScraper', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../services/articleScraper')>();
    return {
        ...actual,
        scrapeArticle: vi.fn(() => Promise.resolve(null))
    };
});

vi.mock('../services/offlineStorage', () => ({
    isArticleSaved: vi.fn(() => Promise.resolve(false)),
    saveForOffline: vi.fn(() => Promise.resolve(true)),
    removeOfflineArticle: vi.fn(() => Promise.resolve(true))
}));

vi.mock('./ShareCard', () => ({
    default: () => null
}));

vi.mock('./RelatedNews', () => ({
    default: () => null
}));

beforeEach(async () => {
    await setupTestDatabase();
});

afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await teardownTestDatabase();
});

const baseNews = {
    id: 'test-1',
    title: 'টেস্ট সংবাদ',
    link: '',
    pubDate: new Date().toISOString(),
    image: '',
    source: 'প্রথম আলো',
    sourceColor: '#d32f2f',
    category: 'জাতীয়',
    content: 'নিরাপদ প্লেইন টেক্সট কন্টেন্ট।',
    contentHtml: '<p>নিরাপদ অনুচ্ছেদ</p><script>window.__xss = true;</script><img src="x" onerror="window.__xss=true" />',
    revisions: [
        {
            title: 'পূর্ববর্তী শিরোনাম',
            updatedAt: Date.now(),
            content: '<p>পূর্ববর্তী অংশ</p><script>alert("rev")</script><a href="javascript:alert(1)">লিংক</a>'
        }
    ]
};

describe('NewsModal HTML sanitization', () => {
    it('sanitizes the main article body and all revision views synchronously', () => {
        const { container, getByText } = render(
            <NewsModal
                news={baseNews}
                onClose={() => {}}
                isBookmarked={false}
                onToggleBookmark={() => {}}
            />
        );

        expect(container.querySelector('script')).toBeNull();
        expect(container.innerHTML).not.toContain('onerror');
        expect(container.textContent).toContain('নিরাপদ অনুচ্ছেদ');

        fireEvent.click(getByText(/পূর্বের ভার্সন/));

        expect(container.querySelector('script')).toBeNull();
        expect(container.innerHTML).not.toContain('javascript:');
        expect(container.textContent).toContain('পূর্ববর্তী অংশ');
        expect(container.textContent).toContain('বর্তমান সংস্করণ');
    });

    it('falls back to safe plain text and never renders raw HTML if sanitization fails', () => {
        vi.spyOn(sanitizeModule, 'sanitizeArticleHtmlResult').mockReturnValue({
            html: '',
            ok: false,
            error: new Error('mock failure')
        });

        const { container } = render(
            <NewsModal
                news={baseNews}
                onClose={() => {}}
                isBookmarked={false}
                onToggleBookmark={() => {}}
            />
        );

        expect(container.querySelector('script')).toBeNull();
        expect(container.innerHTML).not.toContain('onerror');
        expect(container.querySelector('[role="alert"]')).not.toBeNull();
        expect(container.textContent).toContain('নিরাপদ প্লেইন টেক্সট কন্টেন্ট।');
    });
});
