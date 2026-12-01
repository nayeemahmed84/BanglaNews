import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Header from './Header';

vi.mock('./WeatherWidget', () => ({
    default: () => <div data-testid="weather-widget" />,
}));

function StatefulHeader({
    onSearchSubmit,
    onClearSearch,
}: {
    onSearchSubmit?: (q: string) => void;
    onClearSearch?: () => void;
}) {
    const [query, setQuery] = useState('');
    return (
        <Header
            searchQuery={query}
            onSearch={setQuery}
            onSearchSubmit={onSearchSubmit}
            onClearSearch={onClearSearch}
        />
    );
}

describe('Header Search', () => {
    it('accepts direct text input without transliteration', () => {
        render(<StatefulHeader />);
        const input = screen.getByPlaceholderText('খবর খুঁজুন...') as HTMLInputElement;

        fireEvent.change(input, { target: { value: 'bangladesh' } });
        expect(input.value).toBe('bangladesh');

        fireEvent.change(input, { target: { value: 'বাংলাদেশ' } });
        expect(input.value).toBe('বাংলাদেশ');
    });

    it('submits search query on Enter', () => {
        const onSearchSubmit = vi.fn();
        render(<StatefulHeader onSearchSubmit={onSearchSubmit} />);
        const input = screen.getByPlaceholderText('খবর খুঁজুন...') as HTMLInputElement;

        fireEvent.change(input, { target: { value: 'ঢাকা' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        expect(onSearchSubmit).toHaveBeenCalledWith('ঢাকা');
    });

    it('clears search input when clicking clear button', () => {
        const onClearSearch = vi.fn();
        render(<StatefulHeader onClearSearch={onClearSearch} />);
        const input = screen.getByPlaceholderText('খবর খুঁজুন...') as HTMLInputElement;

        fireEvent.change(input, { target: { value: 'খবর' } });
        expect(input.value).toBe('খবর');

        fireEvent.click(screen.getByTitle('Clear search'));
        expect(input.value).toBe('');
        expect(onClearSearch).toHaveBeenCalledTimes(1);
    });
});
