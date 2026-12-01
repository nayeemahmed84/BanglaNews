export const PHOTO_CARD_TEMPLATES = [
    { id: 'tv-dark', label: 'টিভি কার্ড', description: 'ফুল-ব্লিড ডার্ক' },
    { id: 'editorial-light', label: 'সম্পাদকীয়', description: 'ক্লাসিক লাইট' },
    { id: 'breaking-band', label: 'ব্রেকিং', description: 'হাইলাইট ব্যান্ড' },
    { id: 'quote-card', label: 'উক্তি কার্ড', description: 'মিনিমাল উক্তি' }
];

export const ASPECT_RATIOS = [
    { id: 'square', label: '১:১ ফিড', width: 540, height: 540 },
    { id: 'portrait', label: '৪:৫ পোর্ট্রেট', width: 540, height: 675 },
    { id: 'story', label: '৯:১৬ স্টোরি', width: 540, height: 960 }
];

export const FOCAL_POSITIONS = [
    { id: 'top', label: 'উপরে', cssValue: 'center 18%' },
    { id: 'center', label: 'মাঝে', cssValue: 'center 50%' },
    { id: 'bottom', label: 'নিচে', cssValue: 'center 82%' }
];

/**
 * Splits a Bangla news headline into regular and highlighted segments,
 * inspired by Bangladeshi news portals (colon lead-ins, quoted phrases, or opening hook).
 */
export function parseHeadlineSegments(rawTitle, enabled = true) {
    const title = String(rawTitle || '').trim();
    if (!title) return [];
    if (!enabled) return [{ text: title, highlight: false }];

    // 1. Highlight lead-in before a colon (e.g., "ব্রেকিং: ..." or "ঢাকায় বৃষ্টি: ...")
    const colonMatch = title.match(/^(.{2,40}?(?::|ঃ))(\s+.*)$/s);
    if (colonMatch) {
        return [
            { text: colonMatch[1], highlight: true },
            { text: colonMatch[2], highlight: false }
        ];
    }

    // 2. Highlight quoted phrases (‘...’, “...”, "...", '...')
    const quoteRegex = /(‘[^’]{2,}’|“[^”]{2,}”|"[^"]{2,}"|'[^']{2,}')/g;
    if (quoteRegex.test(title)) {
        const parts = title.split(quoteRegex).filter(Boolean);
        return parts.map((part) => ({
            text: part,
            highlight: /^(‘.*’|“.*”|".*"|'.*')$/.test(part)
        }));
    }

    // 3. Fallback: highlight the opening hook (first 2 words, up to ~26 chars) if headline has enough words
    const words = title.split(/\s+/);
    if (words.length >= 5) {
        const hookWords = words.slice(0, 2).join(' ');
        if (hookWords.length <= 26) {
            const rest = title.slice(hookWords.length);
            return [
                { text: hookWords, highlight: true },
                { text: rest, highlight: false }
            ];
        }
    }

    return [{ text: title, highlight: false }];
}

/**
 * Computes balanced headline font size (in px for a 540px-wide canvas)
 * based on character count, template, and aspect ratio.
 */
export function getHeadlineFontSize(title, templateId, ratioId) {
    const length = String(title || '').trim().length;
    let baseSize;

    if (length <= 36) baseSize = 33;
    else if (length <= 60) baseSize = 29;
    else if (length <= 88) baseSize = 25;
    else if (length <= 120) baseSize = 22;
    else baseSize = 19;

    if (templateId === 'quote-card') {
        baseSize += 3;
    } else if (templateId === 'editorial-light') {
        baseSize -= 1;
    }

    if (ratioId === 'portrait') {
        baseSize += 2;
    } else if (ratioId === 'story') {
        baseSize += 4;
    }

    return Math.max(18, Math.min(40, baseSize));
}

export function escapeCssUrl(url) {
    return String(url || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
