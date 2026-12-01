export interface CategoryItem {
    readonly id: string;
    readonly label: string;
}

export const SPECIAL_FILTERS: readonly CategoryItem[] = Object.freeze([
    { id: 'All', label: 'সব খবর' },
    { id: 'Saved', label: 'সংরক্ষিত' },
    { id: 'Offline', label: 'অফলাইন' },
    { id: 'Following', label: 'আপনার জন্য' }
]);

export const ARTICLE_CATEGORIES: readonly CategoryItem[] = Object.freeze([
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

export const FEED_FILTER_ITEMS: readonly CategoryItem[] = Object.freeze([
    ...SPECIAL_FILTERS,
    ...ARTICLE_CATEGORIES
]);

export const DEFAULT_CATEGORY_OPTIONS: readonly CategoryItem[] = Object.freeze([
    SPECIAL_FILTERS[0], // All
    ...ARTICLE_CATEGORIES
]);

export const DIGEST_CATEGORY_IDS: readonly string[] = Object.freeze([
    'All',
    ...ARTICLE_CATEGORIES.map((c) => c.id)
]);

const LABEL_MAP = new Map<string, string>(FEED_FILTER_ITEMS.map((item) => [item.id, item.label]));
const VALID_CATEGORY_IDS = new Set<string>(FEED_FILTER_ITEMS.map((item) => item.id));

export const getCategoryLabel = (categoryId: string): string => {
    return LABEL_MAP.get(categoryId) || categoryId;
};

export const normalizeCategoryId = (categoryId: unknown): string => {
    if (typeof categoryId === 'string' && VALID_CATEGORY_IDS.has(categoryId)) {
        return categoryId;
    }
    return 'All';
};
