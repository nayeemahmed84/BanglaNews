import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import NewsCard from './NewsCard';

afterEach(() => {
    cleanup();
});

const baseNews = {
    id: 'n-1',
    title: 'সংবাদ শিরোনাম',
    link: 'https://example.com/n-1',
    pubDate: new Date().toISOString(),
    isDateUnknown: false,
    image: '',
    sourceColor: '#ed1c24',
    category: 'Politics',
    content: 'সংক্ষিপ্ত বিবরণ।'
};

describe('Truthful source-coverage labels', () => {
    it('does not label a single-source story from a known publisher as verified', () => {
        const { container } = render(
            <NewsCard
                news={{
                    ...baseNews,
                    source: 'Prothom Alo',
                    coverageCount: 1,
                    coverageSources: ['Prothom Alo'],
                    showCoverageBadge: false
                }}
                isRead={false}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onClick={() => {}}
            />
        );

        expect(container.textContent).not.toContain('ভেরিফাইড');
        expect(container.textContent).not.toContain('কাভার করেছে');
    });

    it('labels multi-source stories with coverage count and exposes the source list without claiming verification', () => {
        const { container, getByTitle } = render(
            <NewsCard
                news={{
                    ...baseNews,
                    source: 'BBC Bangla',
                    coverageCount: 3,
                    coverageSources: ['BBC Bangla', 'প্রথম আলো', 'বিডিনিউজ২৪'],
                    showCoverageBadge: true
                }}
                isRead={false}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onClick={() => {}}
            />
        );

        expect(container.textContent).not.toContain('ভেরিফাইড');
        expect(container.textContent).toContain('3টি উৎস কাভার করেছে');
        const badge = getByTitle('উৎসসমূহ: BBC Bangla, প্রথম আলো, বিডিনিউজ২৪');
        expect(badge).toBeTruthy();
    });
});
