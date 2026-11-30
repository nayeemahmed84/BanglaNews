import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { CLASSIFIER_CATEGORY_IDS } from './textAnalysis';
import {
    ARTICLE_CATEGORIES,
    DEFAULT_CATEGORY_OPTIONS,
    DIGEST_CATEGORY_IDS,
    SPECIAL_FILTERS,
    getCategoryLabel,
    normalizeCategoryId
} from './categories';
import FilterBar from '../components/FilterBar';

afterEach(() => {
    cleanup();
});

describe('Shared news category registry', () => {
    it('includes every category emitted by getSmartCategory across filter, settings, and digest', () => {
        const articleIds = ARTICLE_CATEGORIES.map((c) => c.id);
        const defaultOptionIds = DEFAULT_CATEGORY_OPTIONS.map((c) => c.id);

        for (const catId of CLASSIFIER_CATEGORY_IDS) {
            expect(articleIds).toContain(catId);
            expect(defaultOptionIds).toContain(catId);
            expect(DIGEST_CATEGORY_IDS).toContain(catId);
            expect(getCategoryLabel(catId)).not.toBe(catId);
        }

        // Special filters remain separate from article categories
        const specialIds = SPECIAL_FILTERS.map((f) => f.id);
        expect(specialIds).toEqual(['All', 'Saved', 'Offline', 'Following']);
        for (const specialId of ['Saved', 'Offline', 'Following']) {
            expect(articleIds).not.toContain(specialId);
        }
    });

    it('falls back to All when an unsupported persisted category is normalized', () => {
        expect(normalizeCategoryId('Health')).toBe('Health');
        expect(normalizeCategoryId('RemovedCategory')).toBe('All');
        expect(normalizeCategoryId(null)).toBe('All');
    });

    it('allows selecting every classifier category in FilterBar', () => {
        const onCategoryChange = vi.fn();
        const { getByRole } = render(
            <FilterBar selectedCategory="All" onCategoryChange={onCategoryChange} onManageTopics={() => {}} />
        );

        for (const catId of CLASSIFIER_CATEGORY_IDS) {
            const label = getCategoryLabel(catId);
            const btn = getByRole('button', { name: label });
            fireEvent.click(btn);
            expect(onCategoryChange).toHaveBeenLastCalledWith(catId);
        }
    });
});
