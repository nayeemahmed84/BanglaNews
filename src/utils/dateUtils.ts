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
export const MIN_NEWS_RETENTION_DAYS = 1;
export const MAX_NEWS_RETENTION_DAYS = 30;

/**
 * Clamps a user-configured news retention/pull window (in days) into [1, 30],
 * falling back to `MAX_AGE_DAYS` (3) when invalid or unset.
 */
export const normalizeNewsRetentionDays = (value: unknown): number => {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(parsed)) return MAX_AGE_DAYS;
    return Math.min(MAX_NEWS_RETENTION_DAYS, Math.max(MIN_NEWS_RETENTION_DAYS, Math.round(parsed)));
};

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

const RELATIVE_TIME_REGEX =
    /(\d+)\s*(সেকেন্ড|মিনিট|ঘণ্টা|ঘন্টা|দিন|সপ্তাহ|মাস|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|week|weeks|month|months)\s*(?:আগে|পূর্বে|ago)(?=$|\s|[,.;:|।])/i;

const JUST_NOW_REGEX = /^(?:এইমাত্র|এখনই|just\s*now|moments?\s*ago)$/i;
const YESTERDAY_REGEX = /^(?:গতকাল|yesterday)$/i;

/**
 * Extracts a publication Date from a URL containing `/YYYY/MM/DD/` or `/YYYY-MM-DD/`.
 */
export const extractDateFromUrl = (rawUrl: string | null | undefined): Date | null => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const match = rawUrl.match(/(?:\/|[^\d])(20[1-3]\d)[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])(?:\/|[^\d]|$)/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    if (Number.isNaN(d.getTime())) return null;
    // Reject dates in the distant future (> 2 days ahead)
    if (d.getTime() > Date.now() + 2 * 24 * 60 * 60 * 1000) return null;
    return d;
};

/**
 * Parses standard ISO/RFC dates, Bangla-digit and Bangla-month date strings,
 * and Bangla/English relative time strings (e.g. "৫ মিনিট আগে", "2 hours ago").
 * Returns a valid Date instance or null if absent/unparseable.
 */
export const parsePublicationDate = (dateInput: DateInput, referenceNow: Date = new Date()): Date | null => {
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

        // Remove common extraneous prefixes
        s = s
            .replace(/^Time:\s*/i, '')
            .replace(/^প্রকাশিত\s*:?\s*/i, '')
            .replace(/^প্রকাশ\s*:?\s*/i, '')
            .replace(/^আপডেট\s*:?\s*/i, '')
            .replace(/^হালনাগাদ\s*:?\s*/i, '')
            .trim();

        // Check relative Bangla / English time phrases (e.g., "৫ মিনিট আগে", "3 hours ago", "এইমাত্র")
        if (JUST_NOW_REGEX.test(s)) {
            return new Date(referenceNow.getTime());
        }
        if (YESTERDAY_REGEX.test(s)) {
            return new Date(referenceNow.getTime() - 24 * 60 * 60 * 1000);
        }
        const relMatch = s.match(RELATIVE_TIME_REGEX);
        if (relMatch) {
            const amount = Number(relMatch[1]);
            const unit = relMatch[2].toLowerCase();
            if (Number.isFinite(amount) && amount >= 0) {
                let multiplierMs = 0;
                if (unit.startsWith('sec') || unit === 'সেকেন্ড') multiplierMs = 1000;
                else if (unit.startsWith('min') || unit === 'মিনিট') multiplierMs = 60 * 1000;
                else if (unit.startsWith('h') || unit === 'ঘণ্টা' || unit === 'ঘন্টা') multiplierMs = 60 * 60 * 1000;
                else if (unit.startsWith('day') || unit === 'দিন') multiplierMs = 24 * 60 * 60 * 1000;
                else if (unit.startsWith('week') || unit === 'সপ্তাহ') multiplierMs = 7 * 24 * 60 * 60 * 1000;
                else if (unit.startsWith('month') || unit === 'মাস') multiplierMs = 30 * 24 * 60 * 60 * 1000;

                if (multiplierMs > 0) {
                    return new Date(referenceNow.getTime() - amount * multiplierMs);
                }
            }
        }

        // Replace Bangla months
        for (const [bnMonth, enMonth] of Object.entries(BANGLA_MONTHS)) {
            s = s.replace(new RegExp(bnMonth, 'gi'), enMonth);
        }

        // Normalize Bangla AM/PM markers and separators
        s = s
            .replace(/পূর্বাহ্ণ|সকাল/g, 'AM')
            .replace(/অপরাহ্ণ|বিকাল|রাত|সন্ধ্যা/g, 'PM')
            .replace(/\|/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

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
    const parsed = parsePublicationDate(dateInput, now);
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
 * Formats a publication date as a relative Bangla string.
 * If the publication date is unknown/invalid and a `fallbackDate` (such as the article's
 * scrape/fetch timestamp) is provided, formats that timestamp instead of showing "তারিখ অজানা".
 */
export const formatPublicationDate = (
    pubDate: DateInput,
    isDateUnknown: boolean = false,
    fallbackDate?: DateInput
): string => {
    const parsed = !isDateUnknown ? parsePublicationDate(pubDate) : null;
    const resolved = parsed || (fallbackDate !== undefined ? parsePublicationDate(fallbackDate) : null);
    if (!resolved) return UNKNOWN_DATE_LABEL;
    try {
        return formatDistanceToNow(resolved, { addSuffix: true, locale: bn });
    } catch {
        return UNKNOWN_DATE_LABEL;
    }
};

/**
 * Formats a publication time for compact displays.
 * If the publication date is unknown/invalid and a `fallbackDate` (such as the article's
 * scrape/fetch timestamp) is provided, formats that timestamp instead of showing "তারিখ অজানা".
 */
export const formatPublicationTime = (
    pubDate: DateInput,
    isDateUnknown: boolean = false,
    locale: string = 'bn-BD',
    fallbackDate?: DateInput
): string => {
    const parsed = !isDateUnknown ? parsePublicationDate(pubDate) : null;
    const resolved = parsed || (fallbackDate !== undefined ? parsePublicationDate(fallbackDate) : null);
    if (!resolved) return UNKNOWN_DATE_LABEL;
    try {
        return resolved.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    } catch {
        return UNKNOWN_DATE_LABEL;
    }
};
