export const SPECIAL_FILTERS = Object.freeze([
    { id: 'All', label: 'সব খবর' },
    { id: 'Saved', label: 'সংরক্ষিত' },
    { id: 'Offline', label: 'অফলাইন' },
    { id: 'Following', label: 'আপনার জন্য' }
]);

export const ARTICLE_CATEGORIES = Object.freeze([
    { id: 'Politics', label: 'রাজনীতি' },
    { id: 'Sports', label: 'খেলা' },
    { id: 'Entertainment', label: 'বিনোদন' },
    { id: 'Business', label: 'অর্থনীতি' },
    { id: 'Technology', label: 'প্রযুক্তি' },
    { id: 'Health', label: 'স্বাস্থ্য' },
    { id: 'World', label: 'আন্তর্জাতিক' },
    { id: 'Lifestyle', label: 'লাইফস্টাইল' },
    { id: 'General', label: 'অন্যান্য' }
]);

export const FEED_FILTER_ITEMS = Object.freeze([
    ...SPECIAL_FILTERS,
    ...ARTICLE_CATEGORIES
]);

export const DEFAULT_CATEGORY_OPTIONS = Object.freeze([
    SPECIAL_FILTERS[0], // All
    ...ARTICLE_CATEGORIES
]);

export const DIGEST_CATEGORY_IDS = Object.freeze([
    'All',
    ...ARTICLE_CATEGORIES.map((c) => c.id)
]);

const LABEL_MAP = new Map(FEED_FILTER_ITEMS.map((item) => [item.id, item.label]));
const VALID_CATEGORY_IDS = new Set(FEED_FILTER_ITEMS.map((item) => item.id));

export const getCategoryLabel = (categoryId) => {
    return LABEL_MAP.get(categoryId) || categoryId;
};

export const normalizeCategoryId = (categoryId) => {
    if (typeof categoryId === 'string' && VALID_CATEGORY_IDS.has(categoryId)) {
        return categoryId;
    }
    return 'All';
};
