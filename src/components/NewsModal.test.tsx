import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react';
import NewsModal from './NewsModal';
import * as sanitizeModule from '../utils/sanitizeHtml';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers.js';
import { clearLearnedBoilerplateCache } from '../services/database/repositories/boilerplateRepository';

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
    clearLearnedBoilerplateCache();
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

    it('rejects poisoned multi-article inline HTML under a different headline', () => {
        const poisonedHtml = `
            <section>
                <article class="news-details-content"><p>${'চলতি বছর বিদেশ থেকে পাঁচ হাজারের বেশি প্রবাসী কর্মীর মরদেহ দেশে এসেছে। রামরুর প্রতিবেদনে এই তথ্য উঠে এসেছে। '.repeat(4)}</p></article>
                <article class="news-details-content"><p>${'গুলিস্তানে ফ্লাইওভার থেকে ককটেল নিক্ষেপের ঘটনায় আহত এক পথচারীকে হাসপাতালে নেওয়া হয়েছে। '.repeat(4)}</p></article>
            </section>
        `;
        const { container } = render(
            <NewsModal
                news={{
                    ...baseNews,
                    id: 'poisoned-multi-1',
                    title: 'গুলিস্তানে ফ্লাইওভার থেকে ককটেল নিক্ষেপ, বিস্ফোরণে আহত ১',
                    content: 'বিস্তারিত দেখতে ক্লিক করুন...',
                    contentHtml: poisonedHtml,
                    revisions: [],
                }}
                onClose={() => {}}
                isBookmarked={false}
                onToggleBookmark={() => {}}
            />
        );

        expect(container.textContent).not.toContain('প্রবাসী কর্মীর মরদেহ');
        expect(container.textContent).toContain('বিস্তারিত দেখতে ক্লিক করুন...');
    });

    it('deduplicates a repeated leading body image against the hero image and promotes the clean RisingBD photo', () => {
        const framedHero = 'https://cdn.risingbd.com/media/imgAll/2026December/SM/suvendu-2612251800.jpg';
        const cleanLead = 'https://cdn.risingbd.com/media/imgAll/2026December/suvendu-2612251800.jpg';
        const { container } = render(
            <NewsModal
                news={{
                    ...baseNews,
                    id: 'risingbd-dup-1',
                    source: 'রাইজিংবিডি',
                    sourceId: 'risingbd',
                    title: 'শেখ হাসিনার দেশে ফেরা নিয়ে অবস্থান বদলালেন শুভেন্দু',
                    image: framedHero,
                    content: 'শেখ হাসিনার দেশে ফেরা নিয়ে অবস্থান বদলালেন পশ্চিমবঙ্গের বিরোধী দলনেতা শুভেন্দু অধিকারী।',
                    contentHtml: `<figure><img src="${cleanLead}" alt="শুভেন্দু" /></figure><p>শেখ হাসিনার দেশে ফেরা নিয়ে অবস্থান বদলালেন পশ্চিমবঙ্গের বিরোধী দলনেতা শুভেন্দু অধিকারী।</p>`,
                    revisions: [],
                }}
                onClose={() => {}}
                isBookmarked={false}
                onToggleBookmark={() => {}}
            />
        );

        const heroImg = container.querySelector('.modal-image img') as HTMLImageElement | null;
        expect(heroImg).not.toBeNull();
        expect(heroImg?.getAttribute('src')).toBe(cleanLead);
        expect(container.querySelectorAll('.modal-article-body img')).toHaveLength(0);
    });
});

describe('NewsModal highlight right-click cleaner context menu', () => {
    it('adds highlighted text to cleaner database, removes it live, and supports Undo', async () => {
        const articleNews = {
            ...baseNews,
            id: 'cleaner-ctx-1',
            sourceId: 'prothomalo',
            title: 'রাজধানীতে মেট্রোরেল',
            content: 'রাজধানীতে মেট্রোরেল চালু হয়েছে। JUNK_TOKEN যাত্রীরা খুশি।',
            contentHtml: '<p>রাজধানীতে মেট্রোরেল চালু হয়েছে। JUNK_TOKEN যাত্রীরা খুশি।</p>',
            revisions: [],
        };

        const { container, getByRole, queryByRole, getByText } = render(
            <NewsModal
                news={articleNews}
                onClose={() => {}}
                isBookmarked={false}
                onToggleBookmark={() => {}}
            />
        );

        const bodyEl = container.querySelector('.modal-article-body') as HTMLElement;
        expect(bodyEl).not.toBeNull();
        expect(bodyEl.textContent).toContain('JUNK_TOKEN');

        // Mock window.getSelection() as if the user highlighted "JUNK_TOKEN" inside the article body
        const mockRemoveAllRanges = vi.fn();
        vi.spyOn(window, 'getSelection').mockReturnValue({
            toString: () => 'JUNK_TOKEN',
            anchorNode: bodyEl.firstChild,
            rangeCount: 1,
            removeAllRanges: mockRemoveAllRanges,
        } as unknown as Selection);

        fireEvent.contextMenu(bodyEl, { clientX: 120, clientY: 160 });

        const menu = getByRole('menu');
        expect(menu).not.toBeNull();
        expect(menu.textContent).toContain('JUNK_TOKEN');

        // Click "Add to cleaner database (for this source)"
        fireEvent.click(getByText('ক্লিনার ডাটাবেজে যোগ করুন'));

        await waitFor(() => {
            expect(queryByRole('menu')).toBeNull();
            expect(bodyEl.textContent).not.toContain('JUNK_TOKEN');
        });
        expect(bodyEl.textContent).toContain('রাজধানীতে মেট্রোরেল চালু হয়েছে।');
        expect(mockRemoveAllRanges).toHaveBeenCalled();

        // Undo toast should appear and restore the text when clicked
        const undoBtn = getByText('বাতিল');
        fireEvent.click(undoBtn);

        await waitFor(() => {
            expect(bodyEl.textContent).toContain('JUNK_TOKEN');
        });
    });
});
