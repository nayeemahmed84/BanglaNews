import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SearchModal } from './SearchModal';

const searchArticlesMock = vi.fn();
const getSearchSuggestionsMock = vi.fn();
const getSearchHistoryMock = vi.fn();
const saveSearchHistoryMock = vi.fn();

vi.mock('../services/search', async () => {
    const actual = await vi.importActual<typeof import('../services/search')>('../services/search');
    return {
        ...actual,
        searchArticles: (...args: unknown[]) => searchArticlesMock(...args),
        getSearchSuggestions: (...args: unknown[]) => getSearchSuggestionsMock(...args),
        getSearchHistory: (...args: unknown[]) => getSearchHistoryMock(...args),
        saveSearchHistory: (...args: unknown[]) => saveSearchHistoryMock(...args),
    };
});

describe('SearchModal', () => {
    beforeEach(() => {
        searchArticlesMock.mockReset();
        getSearchSuggestionsMock.mockReset();
        getSearchHistoryMock.mockReset();
        saveSearchHistoryMock.mockReset();

        getSearchHistoryMock.mockResolvedValue([
            { query: 'ক্রিকেট', resultCount: 4, createdAt: Date.now() },
        ]);
        getSearchSuggestionsMock.mockResolvedValue(['বাংলাদেশ ক্রিকেট দলের জয়']);
        saveSearchHistoryMock.mockResolvedValue(undefined);
        searchArticlesMock.mockResolvedValue({
            results: [
                {
                    id: 'a1',
                    title: 'বাংলাদেশ ক্রিকেট দলের জয়',
                    link: 'https://example.com/1',
                    pubDate: '2026-12-01T10:00:00Z',
                    source: 'প্রথম আলো',
                    sourceId: 'prothomalo',
                    category: 'Sports',
                    snippet: 'ঐতিহাসিক জয়',
                    rank: -10,
                    highlightedTitle: 'বাংলাদেশ <mark>ক্রিকেট</mark> দলের জয়',
                    highlightedContent: 'ঐতিহাসিক জয়',
                },
            ],
            totalCount: 1,
            tookMs: 3,
            query: 'ক্রিকেট',
        });
    });

    it('renders search history on open and executes debounced search', async () => {
        const onSelectArticle = vi.fn();
        const onClose = vi.fn();

        render(
            <SearchModal
                isOpen={true}
                onClose={onClose}
                onSelectArticle={onSelectArticle}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('সাম্প্রতিক তালাশ')).toBeTruthy();
        });

        const input = screen.getByPlaceholderText(/তালাশ করুন/);
        fireEvent.change(input, { target: { value: 'ক্রিকেট' } });

        await waitFor(() => {
            expect(searchArticlesMock).toHaveBeenCalledWith(
                expect.objectContaining({ query: 'ক্রিকেট', highlight: true })
            );
        });

        await waitFor(() => {
            expect(screen.getByText(/1 টি ফলাফল/)).toBeTruthy();
        });

        const resultItem = screen.getByText('প্রথম আলো').closest('li');
        expect(resultItem).toBeTruthy();
        fireEvent.click(resultItem!);

        expect(onSelectArticle).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'a1', title: 'বাংলাদেশ ক্রিকেট দলের জয়' })
        );
        expect(onClose).toHaveBeenCalled();
    });

    it('renders nothing when closed', () => {
        const { container } = render(<SearchModal isOpen={false} onClose={vi.fn()} />);
        expect(container.firstChild).toBeNull();
    });
});
