import { describe, it, expect } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { OfflineIndicator } from './OfflineIndicator';

describe('OfflineIndicator', () => {
  it('renders nothing when online and no SW update is pending', () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    const { container } = render(<OfflineIndicator />);
    expect(container.firstChild).toBeNull();
  });

  it('displays offline status banner when browser goes offline', () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    render(<OfflineIndicator />);

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.getByText(/ক্যাশ করা কন্টেন্ট দেখানো হচ্ছে/)).toBeTruthy();
  });

  it('displays update banner when sw-update-available fires', () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    render(<OfflineIndicator />);

    act(() => {
      window.dispatchEvent(new CustomEvent('sw-update-available'));
    });

    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.getByText(/আপডেট উপলব্ধ/)).toBeTruthy();
  });
});
