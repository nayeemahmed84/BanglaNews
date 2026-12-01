import { formatDistanceToNow } from 'date-fns';
import { bn } from 'date-fns/locale';

export type DateInput = Date | string | number | null | undefined;

export interface DateLikeItem {
    pubDate?: DateInput;
    isDateUnknown?: boolean;
}

export interface MergedPublicationDate {
    pubDate: DateInput;
    isDateUnknown: boolean;
}

export const UNKNOWN_DATE_LABEL = 'তারিখ অজানা';
export const MAX_AGE_DAYS = 3;

const BANGLA_DIGITS: Record<string, string> = {
    '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
    '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9'
};

const BANGLA_MONTHS: Record<string, string> = {
    'জানুয়ারি': 'Jan', 'জানুয়ারি': 'Jan',
    'ফেব্রুয়ারি': 'Feb', 'ফেব্রুয়ারি': 'Feb',
    'মার্চ': 'Mar',
    'এপ্রিল': 'Apr',
    'মে': 'May',
    'জুন': 'Jun',
    'জুলাই': 'Jul',
    'আগস্ট': 'Aug',
    'সেপ্টেম্বর': 'Sep',
    'অক্টোবর': 'Oct',
    'নভেম্বর': 'Nov',
    'ডিসেম্বর': 'Dec',
    'জানু': 'Jan', 'ফেব্রু': 'Feb', 'সেপ্টে': 'Sep', 'অক্টো': 'Oct', 'নভে': 'Nov', 'ডিসে': 'Dec'
};

/**
 * Parses standard ISO/RFC dates as well as Bangla-digit and Bangla-month date strings.
 * Returns a valid Date instance or null if absent/unparseable (never falls back to current time).
 */
export const parsePublicationDate = (dateInput: DateInput): Date | null => {
    if (dateInput === null || dateInput === undefined || dateInput === '') {
        return null;
    }

    if (dateInput instanceof Date) {
        return Number.isNaN(dateInput.getTime()) ? null : dateInput;
    }

    if (typeof dateInput === 'number') {
        if (!Number.isFinite(dateInput)) return null;
        const d = new Date(dateInput);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    try {
        let s = String(dateInput).trim();
        if (!s) return null;

        // Replace Bangla numerals
        s = s.replace(/[০-৯]/g, (m) => BANGLA_DIGITS[m]);

        // Replace Bangla months
        for (const [bnMonth, enMonth] of Object.entries(BANGLA_MONTHS)) {
            s = s.replace(new RegExp(bnMonth, 'gi'), enMonth);
        }

        // Remove common extraneous prefixes
        s = s.replace(/^Time:\s*/i, '').replace(/প্রকাশিত:?\s*/i, '').replace(/আপডেট:?\s*/i, '').trim();

        const d = new Date(s);
        if (!Number.isNaN(d.getTime())) {
            return d;
        }
    } catch {
        return null;
    }

    return null;
};

/**
 * Returns valid timestamp in ms, or null if the item has an unknown/invalid publication date.
 */
export const getValidTimestamp = (itemOrDate: DateInput | DateLikeItem): number | null => {
    if (itemOrDate === null || itemOrDate === undefined) return null;
    if (typeof itemOrDate === 'object' && !(itemOrDate instanceof Date)) {
        if (itemOrDate.isDateUnknown) return null;
        const parsed = parsePublicationDate(itemOrDate.pubDate);
        return parsed ? parsed.getTime() : null;
    }
    const parsed = parsePublicationDate(itemOrDate);
    return parsed ? parsed.getTime() : null;
};

/**
 * Checks whether a publication date is within the recent cutoff window.
 * Unknown/invalid dates return false so they are never silently promoted as recent.
 */
export const isWithinDateRange = (
    dateInput: DateInput,
    now: Date = new Date(),
    maxAgeDays: number = MAX_AGE_DAYS
): boolean => {
    const parsed = parsePublicationDate(dateInput);
    if (!parsed) return false;
    const cutoff = now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000;
    return parsed.getTime() >= cutoff;
};

/**
 * Deterministic descending sort by publication date.
 * Items with valid dates sort newest-first; items with unknown dates always sort after all dated items.
 */
export const compareByPubDateDesc = (
    a: DateInput | DateLikeItem,
    b: DateInput | DateLikeItem
): number => {
    const aTime = getValidTimestamp(a);
    const bTime = getValidTimestamp(b);

    if (aTime === null && bTime === null) return 0;
    if (aTime === null) return 1;
    if (bTime === null) return -1;
    return bTime - aTime;
};

/**
 * Merges publication date metadata between an existing cached article and an incoming article.
 * Never replaces a previously known publication date with an unknown one.
 */
export const mergePublicationDate = (
    existing: DateLikeItem | null | undefined,
    incoming: DateLikeItem | null | undefined
): MergedPublicationDate => {
    const existingDate = existing && !existing.isDateUnknown ? parsePublicationDate(existing.pubDate) : null;
    const incomingDate = incoming && !incoming.isDateUnknown ? parsePublicationDate(incoming.pubDate) : null;

    if (existingDate) {
        return { pubDate: existing?.pubDate, isDateUnknown: false };
    }
    if (incomingDate) {
        return { pubDate: incoming?.pubDate, isDateUnknown: false };
    }
    return { pubDate: null, isDateUnknown: true };
};

/**
 * Formats a publication date as a relative Bangla string, or a neutral "date unavailable" label.
 */
export const formatPublicationDate = (pubDate: DateInput, isDateUnknown: boolean = false): string => {
    if (isDateUnknown) return UNKNOWN_DATE_LABEL;
    const parsed = parsePublicationDate(pubDate);
    if (!parsed) return UNKNOWN_DATE_LABEL;
    try {
        return formatDistanceToNow(parsed, { addSuffix: true, locale: bn });
    } catch {
        return UNKNOWN_DATE_LABEL;
    }
};

/**
 * Formats a publication time for compact displays, or returns a neutral "date unavailable" label.
 */
export const formatPublicationTime = (
    pubDate: DateInput,
    isDateUnknown: boolean = false,
    locale: string = 'bn-BD'
): string => {
    if (isDateUnknown) return UNKNOWN_DATE_LABEL;
    const parsed = parsePublicationDate(pubDate);
    if (!parsed) return UNKNOWN_DATE_LABEL;
    try {
        return parsed.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    } catch {
        return UNKNOWN_DATE_LABEL;
    }
};
