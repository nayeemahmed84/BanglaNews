import { Settings as SettingsIcon } from 'lucide-react';
import { FEED_FILTER_ITEMS } from '../utils/categories';
import './FilterBar.css';

interface FilterBarProps {
    selectedCategory: string;
    onCategoryChange: (category: string) => void;
    onManageTopics: () => void;
}

const FilterBar = ({ selectedCategory, onCategoryChange, onManageTopics }: FilterBarProps) => {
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
                </div>
            </div>
        </div>
    );
};

export default FilterBar;
