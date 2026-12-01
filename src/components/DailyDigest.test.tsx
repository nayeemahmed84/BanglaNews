import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import DailyDigest from './DailyDigest';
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
});
