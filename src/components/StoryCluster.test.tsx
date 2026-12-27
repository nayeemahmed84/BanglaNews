import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import StoryCluster from './StoryCluster';

afterEach(() => {
    cleanup();
});

const primaryArticle = {
    id: 'art-1',
    title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ',
    link: '',
    pubDate: '2026-11-30T12:00:00Z',
    isDateUnknown: false,
    image: '',
    source: 'প্রথম আলো',
    sourceColor: '#ed1c24',
    category: 'Bangladesh',
    content: 'সংক্ষিপ্ত বিবরণ।'
};

const relatedArticle = {
    id: 'art-2',
    title: 'ঢাকার মেট্রোরেলের চলাচল স্থগিত, ভোগান্তিতে যাত্রীরা',
    link: '',
    pubDate: '2026-11-30T11:30:00Z',
    isDateUnknown: false,
    image: '',
    source: 'বিবিসি বাংলা',
    sourceColor: '#b80000',
    category: 'Bangladesh',
    content: 'অন্য উৎসের বিবরণ।'
};

const sampleCluster = {
    id: 'art-1',
    primary: primaryArticle,
    related: [relatedArticle],
    count: 2,
    sources: ['প্রথম আলো', 'বিবিসি বাংলা'],
    isCluster: true
};

describe('StoryCluster mark-all-read action', () => {
    it('renders mark-all-read button and invokes onMarkAllRead without collapsing the cluster', () => {
        const onMarkAllRead = vi.fn();
        const onArticleClick = vi.fn();

        const { getByRole } = render(
            <StoryCluster
                cluster={sampleCluster}
                isRead={false}
                readIds={new Set()}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onArticleClick={onArticleClick}
                onMarkAllRead={onMarkAllRead}
            />
        );

        const markAllBtn = getByRole('button', { name: 'সবগুলো পঠিত হিসেবে চিহ্নিত করুন' }) as HTMLButtonElement;
        expect(markAllBtn.disabled).toBe(false);
        expect(markAllBtn.getAttribute('aria-pressed')).toBe('false');

        fireEvent.click(markAllBtn);

        expect(onMarkAllRead).toHaveBeenCalledTimes(1);
        expect(onMarkAllRead).toHaveBeenCalledWith(sampleCluster);
        expect(onArticleClick).not.toHaveBeenCalled();

        // Cluster should remain expanded
        const toggleBtn = getByRole('button', { expanded: true });
        expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    });

    it('shows completed disabled state when all articles in the cluster are read', () => {
        const onMarkAllRead = vi.fn();

        const { getByRole, getByText } = render(
            <StoryCluster
                cluster={sampleCluster}
                isRead={true}
                readIds={new Set(['art-1', 'art-2'])}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onArticleClick={() => {}}
                onMarkAllRead={onMarkAllRead}
            />
        );

        const markAllBtn = getByRole('button', { name: 'এই কার্ডের সব সংবাদ পঠিত হয়েছে' }) as HTMLButtonElement;
        expect(markAllBtn.disabled).toBe(true);
        expect(markAllBtn.getAttribute('aria-pressed')).toBe('true');
        expect(getByText('পঠিত')).toBeTruthy();

        fireEvent.click(markAllBtn);
        expect(onMarkAllRead).not.toHaveBeenCalled();
    });

    it('keeps mark-all-read active when only some articles in the cluster are read', () => {
        const onMarkAllRead = vi.fn();

        const { getByRole } = render(
            <StoryCluster
                cluster={sampleCluster}
                isRead={false}
                readIds={new Set(['art-1'])}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onArticleClick={() => {}}
                onMarkAllRead={onMarkAllRead}
            />
        );

        const markAllBtn = getByRole('button', { name: 'সবগুলো পঠিত হিসেবে চিহ্নিত করুন' }) as HTMLButtonElement;
        expect(markAllBtn.disabled).toBe(false);
        fireEvent.click(markAllBtn);
        expect(onMarkAllRead).toHaveBeenCalledTimes(1);
    });

    it('renders top action buttons in the same order as NewsCard: photo card, mark all read, bookmark', () => {
        const { container } = render(
            <StoryCluster
                cluster={sampleCluster}
                isRead={false}
                readIds={new Set()}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onArticleClick={() => {}}
                onOpenPhotoCard={() => {}}
                onMarkAllRead={() => {}}
            />
        );

        const actionClasses = Array.from(container.querySelectorAll('.card-top-actions > button'))
            .map((btn) => btn.className.trim().split(/\s+/)[0]);
        expect(actionClasses).toEqual([
            'photo-card-quick-btn',
            'cluster-mark-read-btn',
            'bookmark-btn',
        ]);
    });

    it('highlights matched search keywords in primary card and expanded related articles', () => {
        const { container } = render(
            <StoryCluster
                cluster={sampleCluster}
                isRead={false}
                readIds={new Set()}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onArticleClick={() => {}}
                searchQuery="মেট্রোরেল বিবিসি"
            />
        );

        const primaryMarks = Array.from(
            container.querySelectorAll('.primary-article .card-title mark.search-highlight')
        ).map((el) => el.textContent);
        const relatedTitleMarks = Array.from(
            container.querySelectorAll('.related-title mark.search-highlight')
        ).map((el) => el.textContent);
        const relatedSourceMarks = Array.from(
            container.querySelectorAll('.related-source mark.search-highlight')
        ).map((el) => el.textContent);

        expect(primaryMarks).toEqual(['মেট্রোরেল']);
        expect(relatedTitleMarks).toEqual(['মেট্রোরেল']);
        expect(relatedSourceMarks).toEqual(['বিবিসি']);
    });
});
