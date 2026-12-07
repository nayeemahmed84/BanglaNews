import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import DailyDigest, { getCleanDigestExcerpt } from './DailyDigest';
import { buildDigestSharePayload } from '../utils/digestShare';

const sampleNews = [
    {
        id: '1',
        title: 'জাতীয় বাজেট ঘোষণা',
        source: 'প্রথম আলো',
        link: 'https://prothomalo.com/budget',
        pubDate: '2026-11-30T10:00:00Z',
        category: 'Business',
        content: 'FULL_SCRAPED_BODY_SHOULD_NOT_BE_SHARED'
    }
];
const sampleCategories = ['All', 'Business'];

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true, writable: true });
});

describe('DailyDigest sharing', () => {
    it('builds payload with date, headline, source, and link without full article body', () => {
        const payload = buildDigestSharePayload(
            [{ category: 'Business', articles: sampleNews }],
            '৩০ নভেম্বর ২০২৬'
        );
        expect(payload.title).toContain('৩০ নভেম্বর ২০২৬');
        expect(payload.text).toContain('জাতীয় বাজেট ঘোষণা');
        expect(payload.text).toContain('প্রথম আলো');
        expect(payload.text).toContain('https://prothomalo.com/budget');
        expect(payload.text).not.toContain('FULL_SCRAPED_BODY_SHOULD_NOT_BE_SHARED');
    });

    it('invokes Web Share API when supported', async () => {
        const shareMock = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true, writable: true });

        const { getByTitle } = render(
            <DailyDigest isOpen={true} onClose={() => {}} news={sampleNews} categories={sampleCategories} />
        );

        fireEvent.click(getByTitle('শেয়ার করুন'));
        await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1));
        expect(shareMock.mock.calls[0][0].text).toContain('https://prothomalo.com/budget');
    });

    it('does not report an error when the user cancels native share (AbortError)', async () => {
        const abortErr = new Error('User cancelled');
        abortErr.name = 'AbortError';
        const shareMock = vi.fn().mockRejectedValue(abortErr);
        Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true, writable: true });

        const { getByTitle, queryByRole } = render(
            <DailyDigest isOpen={true} onClose={() => {}} news={sampleNews} categories={sampleCategories} />
        );

        fireEvent.click(getByTitle('শেয়ার করুন'));
        await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1));
        expect(queryByRole('alert')).toBeNull();
    });

    it('falls back to clipboard when Web Share API is unavailable and reports success', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText },
            configurable: true,
            writable: true
        });

        const { getByTitle, findByRole } = render(
            <DailyDigest isOpen={true} onClose={() => {}} news={sampleNews} categories={sampleCategories} />
        );

        fireEvent.click(getByTitle('শেয়ার করুন'));
        const status = await findByRole('status');
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(status.textContent).toContain('কপি করা হয়েছে');
    });

    it('shows a clear error message when clipboard permission fails', async () => {
        const writeText = vi.fn().mockRejectedValue(new Error('Permission denied'));
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText },
            configurable: true,
            writable: true
        });

        const { getByTitle, findByRole } = render(
            <DailyDigest isOpen={true} onClose={() => {}} news={sampleNews} categories={sampleCategories} />
        );

        fireEvent.click(getByTitle('শেয়ার করুন'));
        const alert = await findByRole('alert');
        expect(alert.textContent).toContain('অনুমতি পাওয়া যায়নি');
    });

    it('opens the selected article and closes the digest when an article is clicked or activated via keyboard', () => {
        const onClose = vi.fn();
        const onSelectArticle = vi.fn();

        const { getByText } = render(
            <DailyDigest
                isOpen={true}
                onClose={onClose}
                onSelectArticle={onSelectArticle}
                news={sampleNews}
                categories={sampleCategories}
            />
        );

        const headline = getByText('জাতীয় বাজেট ঘোষণা');
        fireEvent.click(headline);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onSelectArticle).toHaveBeenCalledWith(sampleNews[0]);

        fireEvent.keyDown(headline.closest('.digest-article') as HTMLElement, { key: 'Enter' });
        expect(onClose).toHaveBeenCalledTimes(2);
        expect(onSelectArticle).toHaveBeenCalledTimes(2);
    });

    it('strips RSS placeholder text and double ellipses from digest excerpts', () => {
        expect(
            getCleanDigestExcerpt({
                id: 'p1',
                title: 'লাকসামে নেতা গ্রেপ্তার',
                source: 'কালের কণ্ঠ',
                link: 'https://example.com/1',
                pubDate: '2026-12-07T10:00:00Z',
                category: 'Politics',
                content: 'বিস্তারিত দেখতে ক্লিক করুন...'
            })
        ).toBe('');

        const clean = getCleanDigestExcerpt({
            id: 'p2',
            title: 'শিরোনাম',
            source: 'প্রথম আলো',
            link: 'https://example.com/2',
            pubDate: '2026-12-07T10:00:00Z',
            category: 'Business',
            summary: '<p>অর্থনৈতিক প্রবৃদ্ধি নিয়ে নতুন পূর্বাভাস দিয়েছে কেন্দ্রীয় ব্যাংক।</p>',
            content: 'বিস্তারিত দেখতে ক্লিক করুন...'
        });
        expect(clean).toBe('অর্থনৈতিক প্রবৃদ্ধি নিয়ে নতুন পূর্বাভাস দিয়েছে কেন্দ্রীয় ব্যাংক।');
    });

    it('filters sections by category pills, shows front-page briefing, and renders empty state when no news', () => {
        const multiNews = [
            ...sampleNews,
            {
                id: '2',
                title: 'বাংলাদেশ ক্রিকেট দলের জয়',
                source: 'ডেইলি স্টার',
                link: 'https://example.com/cricket',
                pubDate: '2026-12-07T10:00:00Z',
                category: 'Sports',
                content: 'রোমাঞ্চকর ম্যাচে জয় পেয়েছে বাংলাদেশ ক্রিকেট দল।'
            }
        ];
        const onSelectArticle = vi.fn();
        const onClose = vi.fn();

        const { container, getByRole, queryByText, unmount } = render(
            <DailyDigest
                isOpen={true}
                onClose={onClose}
                onSelectArticle={onSelectArticle}
                news={multiNews}
                categories={['All', 'Business', 'Sports']}
            />
        );

        // Front-page briefing should show both lead stories
        expect(container.querySelector('.digest-briefing')).not.toBeNull();

        // Filter to Sports only
        fireEvent.click(getByRole('button', { name: 'খেলা' }));
        expect(container.querySelector('.digest-briefing')).toBeNull();
        expect(queryByText('জাতীয় বাজেট ঘোষণা')).toBeNull();
        expect(queryByText('বাংলাদেশ ক্রিকেট দলের জয়')).not.toBeNull();
        unmount();

        // Empty state when no articles
        const empty = render(
            <DailyDigest isOpen={true} onClose={() => {}} news={[]} categories={['All', 'Business']} />
        );
        expect(empty.container.querySelector('.digest-empty')).not.toBeNull();
    });
});
