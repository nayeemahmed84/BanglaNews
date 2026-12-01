/**
 * Estimate reading time for Bengali/Bangla text.
 * Bengali reading speed is ~150 words/min on average.
 */

export interface ReadingTimeEstimate {
    minutes: number;
    label: string;
}

const BENGALI_WPM = 150;

export function estimateReadingTime(text: string | null | undefined): ReadingTimeEstimate {
    if (!text) return { minutes: 0, label: '' };

    // Split on whitespace to count words (works for Bengali & English)
    const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
    const minutes = Math.max(1, Math.round(wordCount / BENGALI_WPM));

    // Convert to Bengali numerals
    const bnDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    const bnMinutes = String(minutes).split('').map(d => bnDigits[+d] || d).join('');

    return {
        minutes,
        label: `পড়তে ${bnMinutes} মিনিট`
    };
}
