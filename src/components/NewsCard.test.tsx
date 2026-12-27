import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import NewsCard from './NewsCard';
import type { NewsArticle } from '../types';

afterEach(() => {
    cleanup();
});

const sampleArticle: NewsArticle = {
    id: 'card-1',
    title: 'ঢাকায় মেট্রোরেল ও Café উদ্বোধন',
    link: '',
    pubDate: '2026-12-26T12:00:00Z',
    isDateUnknown: false,
    image: '',
    source: 'প্রথম আলো',
    sourceColor: '#ed1c24',
    category: 'Bangladesh',
    content: 'মেট্রোরেল সেবা চালু হয়েছে রাজধানী ঢাকায়।',
    summary: 'রাজধানী ঢাকায় নতুন মেট্রোরেল স্টেশন ও Café চালু হয়েছে।',
};

describe('NewsCard search keyword highlighting', () => {
    it('does not render highlight marks when searchQuery is empty or whitespace', () => {
        const { container } = render(<NewsCard news={sampleArticle} searchQuery="   " />);
        expect(container.querySelectorAll('mark.search-highlight')).toHaveLength(0);
    });

    it('highlights matched keywords in title, summary, and source', () => {
        const { container } = render(
            <NewsCard news={sampleArticle} searchQuery="মেট্রোরেল cafe প্রথম" />
        );

        const titleMarks = Array.from(container.querySelectorAll('.card-title mark.search-highlight')).map(
            (el) => el.textContent
        );
        const summaryMarks = Array.from(container.querySelectorAll('.card-summary mark.search-highlight')).map(
            (el) => el.textContent
        );
        const sourceMarks = Array.from(container.querySelectorAll('.source-name mark.search-highlight')).map(
            (el) => el.textContent
        );

        expect(titleMarks).toEqual(['মেট্রোরেল', 'Café']);
        expect(summaryMarks).toEqual(['মেট্রোরেল', 'Café']);
        expect(sourceMarks).toEqual(['প্রথম']);
    });

    it('highlights quoted phrases and ignores excluded terms and boolean operators', () => {
        const { container } = render(
            <NewsCard news={sampleArticle} searchQuery='"নতুন মেট্রোরেল" -রাজধানী OR আলো AND উদ্বোধন' />
        );

        const titleMarks = Array.from(container.querySelectorAll('.card-title mark.search-highlight')).map(
            (el) => el.textContent
        );
        const summaryMarks = Array.from(container.querySelectorAll('.card-summary mark.search-highlight')).map(
            (el) => el.textContent
        );
        const sourceMarks = Array.from(container.querySelectorAll('.source-name mark.search-highlight')).map(
            (el) => el.textContent
        );

        expect(titleMarks).toEqual(['উদ্বোধন']);
        expect(summaryMarks).toEqual(['নতুন মেট্রোরেল']);
        expect(sourceMarks).toEqual(['আলো']);
    });

    it('strips leading decorative arrows from displayed card summary', () => {
        const articleWithArrows: NewsArticle = {
            ...sampleArticle,
            id: 'card-arrows-1',
            summary: '→ → → বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।',
        };
        const { container } = render(<NewsCard news={articleWithArrows} />);
        expect(container.querySelector('.card-summary')?.textContent).toBe(
            'বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।'
        );
    });
});
