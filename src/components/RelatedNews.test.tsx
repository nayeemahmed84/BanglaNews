import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import RelatedNews from './RelatedNews';

afterEach(() => {
    cleanup();
});

const current = {
    id: 'cur-1',
    title: 'ক্রিকেট বিশ্বকাপ বাংলাদেশ দলের প্রস্তুতি',
    link: '',
    content: '',
    category: 'Sports',
    source: 'প্রথম আলো',
    sourceId: 'prothom-alo',
    pubDate: '2026-11-30T10:00:00Z'
};

describe('RelatedNews synchronization and relevance', () => {
    it('recomputes when allNews updates even while currentNews.id stays the same', () => {
        const initialFeed = [
            current,
            {
                id: 'rel-1',
                title: 'ক্রিকেট দলের নতুন কোচ নিয়োগ',
                link: '',
                content: '',
                category: 'Sports',
                source: 'বিডিনিউজ২৪',
                sourceId: 'bdnews24',
                pubDate: '2026-11-30T09:00:00Z'
            }
        ];

        const { container, rerender } = render(
            <RelatedNews currentNews={current} allNews={initialFeed} onArticleClick={() => {}} />
        );

        expect(container.textContent).toContain('ক্রিকেট দলের নতুন কোচ নিয়োগ');
        expect(container.textContent).not.toContain(current.title);

        const updatedFeed = [
            current,
            {
                id: 'rel-2',
                title: 'বিশ্বকাপ স্কোয়াড ঘোষণা করেছে বাংলাদেশ',
                link: '',
                content: '',
                category: 'Sports',
                source: 'বিবিসি বাংলা',
                sourceId: 'bbc-bangla',
                pubDate: '2026-11-30T11:00:00Z'
            }
        ];

        rerender(<RelatedNews currentNews={current} allNews={updatedFeed} onArticleClick={() => {}} />);

        expect(container.textContent).toContain('বিশ্বকাপ স্কোয়াড ঘোষণা করেছে বাংলাদেশ');
        expect(container.textContent).not.toContain('ক্রিকেট দলের নতুন কোচ নিয়োগ');
    });

    it('omits the section when no candidate has a positive relevance score', () => {
        const unrelatedFeed = [
            current,
            {
                id: 'other-1',
                title: 'নতুন স্মার্টফোন বাজারে এসেছে',
                link: '',
                content: '',
                category: 'Technology',
                source: 'প্রথম আলো',
                sourceId: 'prothom-alo',
                pubDate: '2026-11-30T08:00:00Z'
            }
        ];

        const { container } = render(
            <RelatedNews currentNews={current} allNews={unrelatedFeed} onArticleClick={() => {}} />
        );

        expect(container.firstChild).toBeNull();
    });
});
