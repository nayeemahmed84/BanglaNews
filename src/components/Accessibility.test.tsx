import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import NewsCard from './NewsCard';
import NewsTicker from './NewsTicker';
import StoryCluster from './StoryCluster';
import KeyboardShortcuts from './KeyboardShortcuts';

afterEach(() => {
    cleanup();
});

const sampleArticle = {
    id: 'art-1',
    title: 'বাংলাদেশের অর্থনীতিতে নতুন সম্ভাবনা',
    link: 'https://example.com/art-1',
    pubDate: new Date().toISOString(),
    isDateUnknown: false,
    image: '',
    source: 'প্রথম আলো',
    sourceColor: '#ed1c24',
    category: 'Business',
    content: 'সংক্ষিপ্ত সংবাদ বিবরণ।'
};

describe('Feed controls keyboard accessibility & shortcut help', () => {
    it('NewsCard renders native buttons and bookmark click does not activate card', () => {
        const onCardClick = vi.fn();
        const onToggleBookmark = vi.fn();

        const { getByRole } = render(
            <NewsCard
                news={sampleArticle}
                isRead={false}
                isBookmarked={false}
                onToggleBookmark={onToggleBookmark}
                onClick={onCardClick}
            />
        );

        const bookmarkBtn = getByRole('button', { name: 'বুকমার্ক করুন' });
        expect(bookmarkBtn.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(bookmarkBtn);

        expect(onToggleBookmark).toHaveBeenCalledTimes(1);
        expect(onCardClick).not.toHaveBeenCalled();

        const cardBtn = getByRole('button', { name: sampleArticle.title });
        fireEvent.click(cardBtn);
        expect(onCardClick).toHaveBeenCalledTimes(1);
    });

    it('NewsTicker exposes native buttons only for primary items and hides marquee duplicates', () => {
        const onNewsClick = vi.fn();
        const { getAllByRole } = render(
            <NewsTicker news={[sampleArticle]} onNewsClick={onNewsClick} />
        );

        const buttons = getAllByRole('button');
        expect(buttons).toHaveLength(1);
        fireEvent.click(buttons[0]);
        expect(onNewsClick).toHaveBeenCalledWith(sampleArticle);
    });

    it('StoryCluster uses a native expandable button and native related article buttons', () => {
        const onArticleClick = vi.fn();
        const relatedItem = { ...sampleArticle, id: 'art-2', title: 'সম্পর্কিত সংবাদ', source: 'বিবিসি বাংলা' };
        const cluster = {
            id: 'art-1',
            primary: sampleArticle,
            related: [relatedItem],
            count: 2,
            sources: ['প্রথম আলো', 'বিবিসি বাংলা']
        };

        const { getByRole, queryByText } = render(
            <StoryCluster
                cluster={cluster}
                isRead={false}
                isBookmarked={false}
                onToggleBookmark={() => {}}
                onArticleClick={onArticleClick}
            />
        );

        const toggleBtn = getByRole('button', { expanded: true });
        fireEvent.click(toggleBtn);
        expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
        expect(queryByText('সম্পর্কিত সংবাদ')).toBeNull();

        fireEvent.click(toggleBtn);
        expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

        const relatedBtn = getByRole('button', { name: /সম্পর্কিত সংবাদ/ });
        fireEvent.click(relatedBtn);
        expect(onArticleClick).toHaveBeenCalledWith(relatedItem);
    });

    it('KeyboardShortcuts has dialog semantics, manages focus, closes on Escape, and omits unimplemented S', () => {
        const opener = document.createElement('button');
        opener.textContent = 'Open';
        document.body.appendChild(opener);
        opener.focus();

        const onClose = vi.fn();
        const { getByRole, unmount, container } = render(<KeyboardShortcuts onClose={onClose} />);

        const dialog = getByRole('dialog', { name: 'কীবোর্ড শর্টকাট' });
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(dialog.contains(document.activeElement)).toBe(true);
        expect(container.textContent).not.toContain('শেয়ার করুন');

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);

        unmount();
        expect(document.activeElement).toBe(opener);
        opener.remove();
    });
});
