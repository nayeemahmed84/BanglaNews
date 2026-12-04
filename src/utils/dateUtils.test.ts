import { describe, it, expect } from 'vitest';
import {
    parsePublicationDate,
    extractDateFromUrl,
    isWithinDateRange,
    compareByPubDateDesc,
    mergePublicationDate,
    formatPublicationDate,
    formatPublicationTime,
    UNKNOWN_DATE_LABEL
} from './dateUtils';

describe('dateUtils publication date handling', () => {
    it('returns null for absent or malformed dates instead of inventing current time', () => {
        expect(parsePublicationDate(null)).toBeNull();
        expect(parsePublicationDate(undefined)).toBeNull();
        expect(parsePublicationDate('')).toBeNull();
        expect(parsePublicationDate('not-a-valid-date')).toBeNull();
        expect(parsePublicationDate('তারিখ নেই')).toBeNull();
    });

    it('parses standard ISO/RFC dates and Bangla-formatted dates', () => {
        const iso = parsePublicationDate('2026-11-29T10:30:00Z');
        expect(iso).toBeInstanceOf(Date);
        expect(iso?.getUTCFullYear()).toBe(2026);

        const bangla = parsePublicationDate('১৫ জানুয়ারি ২০২৬');
        expect(bangla).toBeInstanceOf(Date);
        expect(bangla?.getFullYear()).toBe(2026);
        expect(bangla?.getMonth()).toBe(0);
        expect(bangla?.getDate()).toBe(15);
    });

    it('enforces the 3-day cutoff deterministically and never promotes unknown dates as recent', () => {
        const now = new Date('2026-11-30T12:00:00Z');
        const recent = new Date('2026-11-29T12:00:00Z');
        const old = new Date('2026-11-20T12:00:00Z');

        expect(isWithinDateRange(recent, now, 3)).toBe(true);
        expect(isWithinDateRange(old, now, 3)).toBe(false);
        expect(isWithinDateRange(null, now, 3)).toBe(false);
        expect(isWithinDateRange('invalid', now, 3)).toBe(false);
    });

    it('sorts valid dates newest-first and always places unknown dates after dated items', () => {
        const items = [
            { id: 'undated-1', pubDate: null, isDateUnknown: true },
            { id: 'older', pubDate: new Date('2026-11-28T10:00:00Z'), isDateUnknown: false },
            { id: 'newest', pubDate: new Date('2026-11-30T10:00:00Z'), isDateUnknown: false },
            { id: 'undated-2', pubDate: 'bad-date', isDateUnknown: false }
        ];

        const sorted = [...items].sort(compareByPubDateDesc);
        expect(sorted.map((i) => i.id)).toEqual(['newest', 'older', 'undated-1', 'undated-2']);
    });

    it('preserves a previously known publication date during cache/source merge', () => {
        const knownDate = new Date('2026-11-29T08:00:00Z');
        const existingKnown = { pubDate: knownDate, isDateUnknown: false };
        const incomingUnknown = { pubDate: null, isDateUnknown: true };

        expect(mergePublicationDate(existingKnown, incomingUnknown)).toEqual({
            pubDate: knownDate,
            isDateUnknown: false
        });

        // Upgrading an unknown cached date when incoming has a valid date
        expect(mergePublicationDate(incomingUnknown, existingKnown)).toEqual({
            pubDate: knownDate,
            isDateUnknown: false
        });

        // Both unknown stays explicitly unknown
        expect(mergePublicationDate(incomingUnknown, incomingUnknown)).toEqual({
            pubDate: null,
            isDateUnknown: true
        });
    });

    it('formats unknown dates with a neutral label instead of a relative timestamp', () => {
        expect(formatPublicationDate(null, true)).toBe(UNKNOWN_DATE_LABEL);
        expect(formatPublicationDate('invalid')).toBe(UNKNOWN_DATE_LABEL);
        expect(formatPublicationTime(null, true)).toBe(UNKNOWN_DATE_LABEL);
        expect(formatPublicationDate(new Date('2026-11-29T12:00:00Z'), false)).not.toBe(UNKNOWN_DATE_LABEL);
    });

    it('parses Bangla/English relative times, extracts URL dates, and uses fallbackDate when unknown', () => {
        const refNow = new Date('2026-12-04T12:00:00Z');
        const bnMins = parsePublicationDate('১৫ মিনিট আগে', refNow);
        expect(bnMins?.getTime()).toBe(refNow.getTime() - 15 * 60 * 1000);

        const bnHours = parsePublicationDate('৩ ঘণ্টা আগে', refNow);
        expect(bnHours?.getTime()).toBe(refNow.getTime() - 3 * 60 * 60 * 1000);

        const enHours = parsePublicationDate('2 hours ago', refNow);
        expect(enHours?.getTime()).toBe(refNow.getTime() - 2 * 60 * 60 * 1000);

        const urlDate = extractDateFromUrl('https://example.com/news/2026/12/04/headline');
        expect(urlDate?.getUTCFullYear()).toBe(2026);
        expect(urlDate?.getUTCMonth()).toBe(11);
        expect(urlDate?.getUTCDate()).toBe(4);

        const fallbackTs = new Date('2026-12-04T11:30:00Z').getTime();
        expect(formatPublicationDate(null, true, fallbackTs)).not.toBe(UNKNOWN_DATE_LABEL);
        expect(formatPublicationTime(null, true, 'bn-BD', fallbackTs)).not.toBe(UNKNOWN_DATE_LABEL);
    });
});
