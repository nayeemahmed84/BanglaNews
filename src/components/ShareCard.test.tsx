import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import ShareCard from './ShareCard';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers';
import {
    parseHeadlineSegments,
    getHeadlineFontSize,
    resolveImageToDataUrl
} from '../utils/photoCardUtils';

const mockCanvasToBlob = vi.fn((cb: (blob: Blob | null) => void, type = 'image/jpeg') => {
    cb(new Blob(['jpg-bytes'], { type }));
});

const mockRenderPhotoCardToCanvas = vi.fn((..._args: unknown[]) =>
    Promise.resolve({
        width: 2160,
        height: 2160,
        toBlob: mockCanvasToBlob
    })
);

vi.mock('../utils/photoCardRenderer', () => ({
    renderPhotoCardToCanvas: (...args: unknown[]) => mockRenderPhotoCardToCanvas(...args)
}));

const mockDownloadBlob = vi.fn();
vi.mock('../utils/downloadBlob', () => ({
    downloadBlob: (...args: unknown[]) => mockDownloadBlob(...args)
}));

const sampleNews = {
    id: 'news-1',
    title: 'ব্রেকিং: ঢাকায় ভারী বৃষ্টিপাতের পূর্বাভাস দিয়েছে আবহাওয়া অফিস',
    link: '',
    content: '',
    image: 'https://example.com/rain.jpg',
    source: 'প্রথম আলো',
    sourceColor: '#d32f2f',
    category: 'জাতীয়',
    pubDate: '2026-11-30T12:00:00Z'
};

beforeEach(() => {
    mockRenderPhotoCardToCanvas.mockClear();
    mockDownloadBlob.mockClear();
    mockCanvasToBlob.mockClear();
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('parseHeadlineSegments', () => {
    it('highlights colon lead-in phrases', () => {
        const segs = parseHeadlineSegments('ব্রেকিং: ঢাকায় ভারী বৃষ্টি', true);
        expect(segs).toEqual([
            { text: 'ব্রেকিং:', highlight: true },
            { text: ' ঢাকায় ভারী বৃষ্টি', highlight: false }
        ]);
    });

    it('highlights quoted phrases in Bangla headlines', () => {
        const segs = parseHeadlineSegments('প্রধান উপদেষ্টা বললেন ‘সংস্কারের বিকল্প নেই’ আজ', true);
        expect(segs.some((s) => s.highlight && s.text === '‘সংস্কারের বিকল্প নেই’')).toBe(true);
    });

    it('highlights opening hook for longer unquoted headlines', () => {
        const segs = parseHeadlineSegments('বাংলাদেশ ক্রিকেট দল আগামী মাসে নতুন সিরিজ খেলবে ঢাকায়', true);
        expect(segs[0]).toEqual({ text: 'বাংলাদেশ ক্রিকেট', highlight: true });
        expect(segs[1].highlight).toBe(false);
    });

    it('returns plain text when highlight is disabled', () => {
        const segs = parseHeadlineSegments('ব্রেকিং: ঢাকায় বৃষ্টি', false);
        expect(segs).toEqual([{ text: 'ব্রেকিং: ঢাকায় বৃষ্টি', highlight: false }]);
    });
});

describe('getHeadlineFontSize', () => {
    it('scales font size down for longer headlines and up for portrait/story', () => {
        const shortSquare = getHeadlineFontSize('সংক্ষিপ্ত শিরোনাম', 'tv-dark', 'square');
        const longSquare = getHeadlineFontSize('ক'.repeat(130), 'tv-dark', 'square');
        const shortStory = getHeadlineFontSize('সংক্ষিপ্ত শিরোনাম', 'tv-dark', 'story');

        expect(shortSquare).toBeGreaterThan(longSquare);
        expect(shortStory).toBeGreaterThan(shortSquare);
    });
});

describe('ShareCard Studio', () => {
    it('defaults to TV Dark template when an image is present and Quote Card when missing', () => {
        const { container, unmount } = render(
            <ShareCard news={sampleNews} onClose={() => {}} />
        );
        expect(container.querySelector('.pc-tpl-tv-dark')).not.toBeNull();
        unmount();

        const { container: noImgContainer } = render(
            <ShareCard news={{ ...sampleNews, image: '' }} onClose={() => {}} />
        );
        expect(noImgContainer.querySelector('.pc-tpl-quote')).not.toBeNull();
    });

    it('falls back to scrape/cached timestamp instead of showing unknown date on photo cards', () => {
        const undatedNews = {
            ...sampleNews,
            pubDate: null,
            isDateUnknown: true,
            cachedAt: new Date('2026-12-04T12:00:00Z').getTime(),
        };
        const { container } = render(<ShareCard news={undatedNews} onClose={() => {}} />);
        const dateText = container.querySelector('.pc-tv-date')?.textContent || '';
        expect(dateText).not.toContain('তারিখ অজানা');
        expect(dateText.length).toBeGreaterThan(4);
    });

    it('switches templates, aspect ratios, and toggles live', () => {
        const { container, getByRole, getByText } = render(
            <ShareCard news={sampleNews} onClose={() => {}} />
        );

        // Switch to Editorial Light
        fireEvent.click(getByRole('radio', { name: /সম্পাদকীয়/ }));
        expect(container.querySelector('.pc-tpl-editorial')).not.toBeNull();
        // No "ফটো কার্ড" pill and source appears only once in the bottom footer (not overlaid on photo)
        expect(container.querySelector('.pc-editorial-pill')).toBeNull();
        expect(container.querySelector('.pc-editorial-source-tag')).toBeNull();
        const editorialFooter = container.querySelector('.pc-editorial-footer');
        expect(editorialFooter?.textContent).toContain('সংবাদ সূত্র: প্রথম আলো');
        expect(editorialFooter?.textContent).not.toContain('ফটো কার্ড');

        // Switch to Breaking Band
        fireEvent.click(getByRole('radio', { name: /ব্রেকিং/ }));
        expect(container.querySelector('.pc-tpl-breaking')).not.toBeNull();

        // Switch aspect ratio to 4:5 Portrait
        fireEvent.click(getByRole('radio', { name: /৪:৫ পোর্ট্রেট/ }));
        expect(getByText(/1620 × 2025 px/)).not.toBeNull();

        // Toggle highlight off
        fireEvent.click(getByRole('button', { name: /হাইলাইট/ }));
        expect(container.querySelector('.pc-headline-highlight')).toBeNull();
    });

    it('exports crisp fixed-size 1080p JPG via native Canvas 2D renderer on download', async () => {
        const { getByRole, findByText } = render(
            <ShareCard news={sampleNews} onClose={() => {}} />
        );

        fireEvent.click(getByRole('button', { name: /ডাউনলোড/ }));

        await waitFor(
            () => {
                expect(mockRenderPhotoCardToCanvas).toHaveBeenCalledTimes(1);
                expect(mockDownloadBlob).toHaveBeenCalledTimes(1);
            },
            { timeout: 2500 }
        );

        const [options] = mockRenderPhotoCardToCanvas.mock.calls[0] as [{ ratio?: { exportScale?: number; width?: number; height?: number } }];
        expect(options.ratio?.exportScale).toBe(4);
        expect(options.ratio?.width).toBe(540);
        expect(options.ratio?.height).toBe(540);
        expect(mockCanvasToBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.96);
        const [, savedFilename] = mockDownloadBlob.mock.calls[0] as [Blob, string];
        expect(savedFilename).toMatch(/\.jpg$/);

        expect(await findByText(/সফলভাবে সংরক্ষণ করা হয়েছে/)).not.toBeNull();
    });

    it('inlines remote images into a CORS-safe data: URL so html2canvas never blanks the photo', async () => {
        // Fake 80-byte PNG payload (starts with PNG magic header)
        const fakePng = new Uint8Array(80);
        fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
            if (String(url).startsWith('https://cdn.kalbela.com/')) {
                // Simulate browser CORS failure on direct fetch
                throw new TypeError('Failed to fetch');
            }
            return {
                ok: true,
                headers: { get: () => 'image/png' },
                arrayBuffer: async () => fakePng.buffer
            } as unknown as Response;
        });

        const dataUrl = await resolveImageToDataUrl('https://cdn.kalbela.com/photo.jpg');
        expect(dataUrl).toMatch(/^data:image\/png;base64,/);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('remembers Photo Card Studio template, ratio, focal point, and toggles across reopen', async () => {
        await setupTestDatabase();
        try {
            const first = render(<ShareCard news={sampleNews} onClose={() => {}} />);

            fireEvent.click(first.getByRole('radio', { name: /সম্পাদকীয়/ }));
            fireEvent.click(first.getByRole('radio', { name: /৪:৫ পোর্ট্রেট/ }));
            fireEvent.click(first.getByRole('radio', { name: /নিচে/ }));
            fireEvent.click(first.getByRole('button', { name: /হাইলাইট/ }));
            fireEvent.click(first.getByRole('button', { name: /ফুটার বার্তা/ }));

            await waitFor(() => {
                expect(first.container.querySelector('.pc-tpl-editorial')).not.toBeNull();
                expect(first.container.querySelector('.pc-ratio-portrait')).not.toBeNull();
            });
            first.unmount();

            // Reopen Photo Card Studio on a different article — all choices should be restored
            const second = render(<ShareCard news={sampleNews} onClose={() => {}} />);
            await waitFor(() => {
                expect(second.container.querySelector('.pc-tpl-editorial')).not.toBeNull();
                expect(second.container.querySelector('.pc-ratio-portrait')).not.toBeNull();
                expect(second.getByRole('radio', { name: /নিচে/ }).getAttribute('aria-checked')).toBe('true');
                expect(second.getByRole('button', { name: /হাইলাইট/ }).getAttribute('aria-pressed')).toBe('false');
                expect(second.getByRole('button', { name: /ফুটার বার্তা/ }).getAttribute('aria-pressed')).toBe('false');
                expect(second.getByRole('button', { name: /ক্যাটাগরি/ }).getAttribute('aria-pressed')).toBe('true');
            });
        } finally {
            await teardownTestDatabase();
        }
    });
});
