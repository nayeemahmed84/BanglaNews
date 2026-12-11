import { Settings as SettingsIcon, Shield } from 'lucide-react';
import { FEED_FILTER_ITEMS } from '../utils/categories';
import './FilterBar.css';

interface FilterBarProps {
    selectedCategory: string;
    onCategoryChange: (category: string) => void;
    onManageTopics: () => void;
    calmModeEnabled?: boolean;
    onToggleCalmMode?: () => void;
    hiddenDistressingCount?: number;
}

const FilterBar = ({
    selectedCategory,
    onCategoryChange,
    onManageTopics,
    calmModeEnabled = false,
    onToggleCalmMode,
    hiddenDistressingCount = 0,
}: FilterBarProps) => {
    return (
        <div className="filter-bar">
            <div className="container filter-content">
                <div className="category-list">
                    {FEED_FILTER_ITEMS.map(({ id, label }) => (
                        <button
                            type="button"
                            key={id}
                            className={`filter-btn ${selectedCategory === id ? 'active' : ''}`}
                            onClick={() => onCategoryChange(id)}
                            aria-pressed={selectedCategory === id}
                        >
                            {label}
                        </button>
                    ))}

                    {selectedCategory === 'Following' && (
                        <button
                            type="button"
                            className="manage-topics-btn"
                            onClick={onManageTopics}
                            title="টপিক ম্যানেজ করুন"
                        >
                            <SettingsIcon size={14} />
                            ম্যানেজ
                        </button>
                    )}

                    {typeof onToggleCalmMode === 'function' && (
                        <button
                            type="button"
                            className={`filter-btn calm-mode-btn ${calmModeEnabled ? 'active' : ''}`}
                            onClick={onToggleCalmMode}
                            aria-pressed={calmModeEnabled}
                            title="শান্ত মোড: সহিংসতা, দুর্ঘটনা ও মর্মান্তিক খবর লুকিয়ে রাখুন (লোকাল AI ফিল্টার)"
                        >
                            <Shield size={13} />
                            <span>
                                শান্ত মোড
                                {calmModeEnabled && hiddenDistressingCount > 0
                                    ? ` (${hiddenDistressingCount} লুকানো)`
                                    : ''}
                            </span>
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

export default FilterBar;
