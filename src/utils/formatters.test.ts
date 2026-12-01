import { describe, it, expect } from 'vitest';
import { formatNumber, formatDate, formatRelativeTime, getLocaleForLanguage } from './formatters';

describe('formatters', () => {
  it('maps language codes to locales', () => {
    expect(getLocaleForLanguage('bn')).toBe('bn-BD');
    expect(getLocaleForLanguage('en')).toBe('en-US');
    expect(getLocaleForLanguage(undefined)).toBe('bn-BD');
  });

  it('formats numbers in Bengali and English locales', () => {
    expect(formatNumber(1234, 'en-US')).toBe('1,234');
    expect(formatNumber(42, 'bn-BD')).toBeTruthy();
  });

  it('formats relative time in Bengali and English', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const fiveMinsAgo = new Date('2026-06-01T11:55:00Z');
    const twoHoursAgo = new Date('2026-06-01T10:00:00Z');

    expect(formatRelativeTime(now, 'en-US', now)).toBe('Just now');
    expect(formatRelativeTime(now, 'bn-BD', now)).toBe('এইমাত্র');
    expect(formatRelativeTime(fiveMinsAgo, 'en-US', now)).toBe('5 min ago');
    expect(formatRelativeTime(twoHoursAgo, 'en-US', now)).toBe('2h ago');
  });

  it('handles invalid or null dates gracefully', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate('not-a-date')).toBe('');
  });
});
