import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import ShareCard from './ShareCard';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers';
import {
    parseHeadlineSegments,
    getHeadlineFontSize,
    getSummaryFontSize,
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

const mockGenerateCaricatureDataUrl = vi.fn(
    async (_url: string, opts: { style: string }) => `data:image/jpeg;base64,caricature-${opts.style}`
);
vi.mock('../utils/caricatureFilter', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../utils/caricatureFilter')>();
    return {
        ...actual,
        generateCaricatureDataUrl: (url: string, opts: { style: string }) =>
            mockGenerateCaricatureDataUrl(url, opts)
    };
});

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
    mockGenerateCaricatureDataUrl.mockClear();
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

    it('highlights explicit **...** AI markers when enabled and strips asterisks when disabled', () => {
        const enabledSegs = parseHeadlineSegments('ঢাকায় **ভারী বৃষ্টিপাতের** পূর্বাভাস', true);
        expect(enabledSegs).toEqual([
            { text: 'ঢাকায় ', highlight: false },
            { text: 'ভারী বৃষ্টিপাতের', highlight: true },
            { text: ' পূর্বাভাস', highlight: false }
        ]);

        const disabledSegs = parseHeadlineSegments('ঢাকায় **ভারী বৃষ্টিপাতের** পূর্বাভাস', false);
        expect(disabledSegs).toEqual([
            { text: 'ঢাকায় ভারী বৃষ্টিপাতের পূর্বাভাস', highlight: false }
        ]);
    });
});

describe('getHeadlineFontSize', () => {
    it('scales font size down for longer headlines, down slightly with summary, and up for portrait/story', () => {
        const shortSquare = getHeadlineFontSize('সংক্ষিপ্ত শিরোনাম', 'tv-dark', 'square');
        const shortSquareWithSummary = getHeadlineFontSize('সংক্ষিপ্ত শিরোনাম', 'tv-dark', 'square', true);
        const longSquare = getHeadlineFontSize('ক'.repeat(130), 'tv-dark', 'square');
        const shortStory = getHeadlineFontSize('সংক্ষিপ্ত শিরোনাম', 'tv-dark', 'story');

        expect(shortSquare).toBeGreaterThan(longSquare);
        expect(shortSquare).toBeGreaterThan(shortSquareWithSummary);
        expect(shortStory).toBeGreaterThan(shortSquare);
        expect(getSummaryFontSize('editorial-light', 'story')).toBeGreaterThan(
            getSummaryFontSize('editorial-light', 'square')
        );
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

    it('renders AI-summarized article lines below the headline, toggles them, and passes them to canvas export', async () => {
        const articleWithContent = {
            ...sampleNews,
            id: 'news-summary-card-1',
            content:
                'আবহাওয়া অধিদপ্তর জানিয়েছে, বঙ্গোপসাগরে সৃষ্ট লঘুচাপের প্রভাবে ঢাকাসহ দেশের আটটি বিভাগে আগামী ৪৮ ঘণ্টায় ভারী থেকে অতি ভারী বৃষ্টিপাত হতে পারে। এই সময়ে নদীবন্দরগুলোকে ২ নম্বর সতর্ক সংকেত দেখাতে বলা হয়েছে এবং নিচু এলাকায় জলাবদ্ধতার আশঙ্কা করা হচ্ছে। জরুরি প্রয়োজন ছাড়া নাগরিকদের বাইরে বের না হওয়ার পরামর্শ দিয়েছে দুর্যোগ ব্যবস্থাপনা মন্ত্রণালয়।'
        };

        const { container, getByRole } = render(
            <ShareCard news={articleWithContent} onClose={() => {}} />
        );

        // Switch to Editorial Light (matches user screenshot layout)
        fireEvent.click(getByRole('radio', { name: /সম্পাদকীয়/ }));

        await waitFor(() => {
            const summaryEl = container.querySelector('.pc-editorial-body .pc-summary');
            expect(summaryEl).not.toBeNull();
            expect(summaryEl?.textContent?.trim().length).toBeGreaterThan(20);
        });

        const summaryText = container.querySelector('.pc-editorial-body .pc-summary')?.textContent || '';

        // Export should pass summary + showSummary=true to Canvas 2D renderer
        fireEvent.click(getByRole('button', { name: /ডাউনলোড/ }));
        await waitFor(() => {
            expect(mockRenderPhotoCardToCanvas).toHaveBeenCalledTimes(1);
        });
        const [options] = mockRenderPhotoCardToCanvas.mock.calls[0] as [
            { summary?: string; showSummary?: boolean }
        ];
        expect(options.showSummary).toBe(true);
        expect(options.summary).toBe(summaryText);

        // Toggling সারাংশ off hides the summary from the photo card
        fireEvent.click(getByRole('button', { name: /সারাংশ/ }));
        expect(container.querySelector('.pc-summary')).toBeNull();

        // Clicking AI মূল পয়েন্ট regenerates and shows the summary without overwriting the headline
        fireEvent.click(getByRole('button', { name: /AI মূল পয়েন্ট/ }));
        await waitFor(() => {
            expect(container.querySelector('.pc-summary')?.textContent?.trim().length).toBeGreaterThan(20);
        });
        expect(container.querySelector('.pc-headline')?.textContent).toContain(articleWithContent.title);
    });

    it('remembers Photo Card Studio template, ratio, focal point, and toggles across reopen', async () => {
        await setupTestDatabase();
        try {
            const first = render(<ShareCard news={sampleNews} onClose={() => {}} />);

            fireEvent.click(first.getByRole('radio', { name: /সম্পাদকীয়/ }));
            fireEvent.click(first.getByRole('radio', { name: /৪:৫ পোর্ট্রেট/ }));
            fireEvent.click(first.getByRole('radio', { name: /নিচে/ }));
            fireEvent.click(first.getByRole('button', { name: /হাইলাইট/ }));
            fireEvent.click(first.getByRole('button', { name: /সারাংশ/ }));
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
                expect(second.getByRole('button', { name: /সারাংশ/ }).getAttribute('aria-pressed')).toBe('false');
                expect(second.getByRole('button', { name: /ফুটার বার্তা/ }).getAttribute('aria-pressed')).toBe('false');
                expect(second.getByRole('button', { name: /ক্যাটাগরি/ }).getAttribute('aria-pressed')).toBe('true');
            });
        } finally {
            await teardownTestDatabase();
        }
    });

    it('toggles satire caricature mode, switches styles, and exports the caricature image', async () => {
        const { container, getByRole } = render(
            <ShareCard news={sampleNews} onClose={() => {}} />
        );

        const caricatureBtn = getByRole('button', { name: /ক্যারিকেচার/ });
        expect(caricatureBtn.getAttribute('aria-pressed')).toBe('false');

        // Enable caricature mode
        fireEvent.click(caricatureBtn);

        await waitFor(() => {
            expect(mockGenerateCaricatureDataUrl).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({ style: 'caricature' })
            );
            const photoEl = container.querySelector('[data-pc-photo="true"]') as HTMLElement | null;
            expect(photoEl?.style.backgroundImage).toContain('caricature-caricature');
        });

        // Switch style to Editorial Comic (পত্রিকা কার্টুন)
        fireEvent.click(getByRole('radio', { name: /পত্রিকা কার্টুন/ }));
        await waitFor(() => {
            expect(mockGenerateCaricatureDataUrl).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({ style: 'comic' })
            );
            const photoEl = container.querySelector('[data-pc-photo="true"]') as HTMLElement | null;
            expect(photoEl?.style.backgroundImage).toContain('caricature-comic');
        });

        // Download should pass the caricature data URL into the Canvas renderer
        fireEvent.click(getByRole('button', { name: /ডাউনলোড/ }));
        await waitFor(() => {
            expect(mockRenderPhotoCardToCanvas).toHaveBeenCalledTimes(1);
        });
        const [options] = mockRenderPhotoCardToCanvas.mock.calls[0] as [{ imageUrl?: string }];
        expect(options.imageUrl).toBe('data:image/jpeg;base64,caricature-comic');
    });

    it('supports inline editing of headline, summary, and category with reset and Canvas export', async () => {
        const { container, getByRole, getByLabelText } = render(
            <ShareCard news={sampleNews} onClose={() => {}} />
        );

        // Open inline text editor
        fireEvent.click(getByRole('button', { name: /টেক্সট এডিট/ }));

        const headlineInput = getByLabelText('শিরোনাম');
        const summaryInput = getByLabelText('সারাংশ');
        const categoryInput = getByLabelText('ক্যাটাগরি / ট্যাগ');

        fireEvent.change(headlineInput, { target: { value: 'ব্যঙ্গ: বৃষ্টি থামাতে ছাতা সম্মেলন' } });
        fireEvent.change(summaryInput, { target: { value: 'শহরের সব ছাতা আজ জরুরি বৈঠকে বসেছে।' } });
        fireEvent.change(categoryInput, { target: { value: 'ব্যঙ্গসংবাদ' } });

        expect(container.querySelector('.pc-headline')?.textContent).toContain('বৃষ্টি থামাতে ছাতা সম্মেলন');
        expect(container.querySelector('.pc-summary')?.textContent).toContain('শহরের সব ছাতা');
        expect(container.querySelector('.pc-tv-ribbon')?.textContent).toContain('ব্যঙ্গসংবাদ');

        // Export passes edited text into Canvas renderer
        fireEvent.click(getByRole('button', { name: /ডাউনলোড/ }));
        await waitFor(() => {
            expect(mockRenderPhotoCardToCanvas).toHaveBeenCalledTimes(1);
        });
        const [options] = mockRenderPhotoCardToCanvas.mock.calls[0] as [
            { title?: string; summary?: string; category?: string }
        ];
        expect(options.title).toBe('ব্যঙ্গ: বৃষ্টি থামাতে ছাতা সম্মেলন');
        expect(options.summary).toBe('শহরের সব ছাতা আজ জরুরি বৈঠকে বসেছে।');
        expect(options.category).toBe('ব্যঙ্গসংবাদ');

        // Reset restores original headline & category
        fireEvent.click(getByRole('button', { name: /রিসেট/ }));
        expect(container.querySelector('.pc-headline')?.textContent).toContain(sampleNews.title);
        expect(container.querySelector('.pc-tv-ribbon')?.textContent).toContain('জাতীয়');
    });

    it('supports custom photo upload, zoom slider, and drag-to-pan reflected in Canvas export', async () => {
        const { container, getByRole, getByLabelText } = render(
            <ShareCard news={sampleNews} onClose={() => {}} />
        );

        // Upload a custom PNG file
        const fileInput = getByLabelText('কাস্টম ছবি আপলোড') as HTMLInputElement;
        const fakeFile = new File(['fake-png-content'], 'satire.png', { type: 'image/png' });
        fireEvent.change(fileInput, { target: { files: [fakeFile] } });

        await waitFor(() => {
            const photoEl = container.querySelector('[data-pc-photo="true"]') as HTMLElement | null;
            expect(photoEl?.style.backgroundImage).toContain('data:image/png;base64,');
        });

        // Adjust zoom slider to 1.6x
        const zoomSlider = getByLabelText('ছবির জুম') as HTMLInputElement;
        fireEvent.change(zoomSlider, { target: { value: '1.6' } });

        // Drag preview frame to pan
        const frame = container.querySelector('.share-card-scaled-frame') as HTMLElement;
        fireEvent.pointerDown(frame, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
        fireEvent.pointerMove(frame, { clientX: 140, clientY: 120, pointerId: 1 });
        fireEvent.pointerUp(frame, { pointerId: 1 });

        const photoEl = container.querySelector('[data-pc-photo="true"]') as HTMLElement;
        expect(photoEl.style.transform).toContain('scale(1.6)');
        expect(photoEl.style.transform).toContain('translate(');

        // Export passes uploaded photo + zoom + pan into Canvas renderer
        fireEvent.click(getByRole('button', { name: /ডাউনলোড/ }));
        await waitFor(() => {
            expect(mockRenderPhotoCardToCanvas).toHaveBeenCalledTimes(1);
        });
        const [options] = mockRenderPhotoCardToCanvas.mock.calls[0] as [
            { imageUrl?: string; photoZoom?: number; photoPanX?: number; photoPanY?: number }
        ];
        expect(options.imageUrl).toMatch(/^data:image\/png;base64,/);
        expect(options.photoZoom).toBe(1.6);
        expect(options.photoPanX).toBeGreaterThan(0);
        expect(options.photoPanY).toBeGreaterThan(0);
    });

    it('renders a source-link QR code with original source name, hides duplicate footer source, and toggles cleanly', async () => {
        const linkedNews = {
            ...sampleNews,
            source: 'জাগো নিউজ ২৪',
            link: 'https://www.jagonews24.com/national/news/123456?utm_source=rss'
        };

        const { container, getByRole } = render(
            <ShareCard news={linkedNews} onClose={() => {}} />
        );

        // QR badge is rendered by default with "সূত্র:" and original source name, and duplicate footer source is hidden
        const qrBadge = container.querySelector('[data-pc-qr="true"]');
        expect(qrBadge).not.toBeNull();
        expect(qrBadge?.textContent).toContain('সূত্র:');
        expect(qrBadge?.textContent).toContain('জাগো নিউজ ২৪');
        expect(qrBadge?.querySelector('svg')).not.toBeNull();
        expect(container.querySelector('.pc-tv-source')).toBeNull();

        // Editorial Light: hides duplicate "সংবাদ সূত্র:" text, and hides footer bar entirely when CTA is off
        fireEvent.click(getByRole('radio', { name: /সম্পাদকীয়/ }));
        expect(container.querySelector('.pc-tpl-editorial [data-pc-qr="true"]')).not.toBeNull();
        expect(container.querySelector('.pc-editorial-footer')?.textContent).not.toContain('সংবাদ সূত্র:');
        fireEvent.click(getByRole('button', { name: /ফুটার বার্তা/ }));
        expect(container.querySelector('.pc-editorial-footer')).toBeNull();

        // Breaking Band & Quote Card hide duplicate source labels when QR is active
        fireEvent.click(getByRole('radio', { name: /ব্রেকিং/ }));
        expect(container.querySelector('.pc-tpl-breaking [data-pc-qr="true"]')).not.toBeNull();
        expect(container.querySelector('.pc-breaking-source')).toBeNull();

        fireEvent.click(getByRole('radio', { name: /উক্তি কার্ড/ }));
        expect(container.querySelector('.pc-tpl-quote [data-pc-qr="true"]')).not.toBeNull();
        expect(container.querySelector('.pc-quote-attribution')).toBeNull();

        // Export passes articleUrl + showQr=true to Canvas 2D renderer
        fireEvent.click(getByRole('button', { name: /ডাউনলোড/ }));
        await waitFor(() => {
            expect(mockRenderPhotoCardToCanvas).toHaveBeenCalledTimes(1);
        });
        const [options] = mockRenderPhotoCardToCanvas.mock.calls[0] as [
            { articleUrl?: string; showQr?: boolean; source?: string }
        ];
        expect(options.articleUrl).toBe(linkedNews.link);
        expect(options.showQr).toBe(true);
        expect(options.source).toBe('জাগো নিউজ ২৪');

        // Toggling কিউআর কোড off hides QR badge and restores source attribution
        const qrToggle = getByRole('button', { name: /কিউআর কোড/ });
        expect(qrToggle.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(qrToggle);
        expect(qrToggle.getAttribute('aria-pressed')).toBe('false');
        expect(container.querySelector('[data-pc-qr="true"]')).toBeNull();
        expect(container.querySelector('.pc-quote-attribution')?.textContent).toContain('জাগো নিউজ ২৪');
    });
});
