import { Search, Moon, Sun, Newspaper, Loader, X, Settings as SettingsIcon, PieChart } from 'lucide-react';
import WeatherWidget from './WeatherWidget';
import './Header.css';

interface HeaderProps {
    onSearch: (query: string) => void;
    searchQuery: string;
    onSearchSubmit?: (query: string) => void;
    remoteSearching?: boolean;
    onClearSearch?: () => void;
    onHomeClick?: () => void;
    onSettingsClick?: () => void;
    onStatsClick?: () => void;
    theme?: string;
    onToggleTheme?: () => void;
}

const Header = ({
    onSearch,
    searchQuery,
    onSearchSubmit,
    remoteSearching,
    onClearSearch,
    onHomeClick,
    onSettingsClick,
    onStatsClick,
    theme = 'light',
    onToggleTheme
}: HeaderProps) => {
    const isDark = theme === 'dark';

    return (
        <header className="header">
            <div className="container header-content">
                <div
                    className="logo-section"
                    style={{ cursor: 'pointer' }}
                    onClick={() => { if (typeof onHomeClick === 'function') onHomeClick(); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && typeof onHomeClick === 'function') onHomeClick(); }}
                    role="button"
                    tabIndex={0}
                >
                    <div className="logo-icon">
                        <Newspaper size={28} />
                    </div>
                    <h1>বাংলার খবর</h1>
                </div>

                <div className="search-bar">
                    <Search className="search-icon" size={20} />
                    <input
                        type="text"
                        placeholder="খবর খুঁজুন..."
                        value={searchQuery}
                        onChange={(e) => onSearch(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && typeof onSearchSubmit === 'function') {
                                onSearchSubmit(e.currentTarget.value);
                            }
                        }}
                    />
                    {searchQuery && (
                        <button
                            className="clear-search"
                            onClick={() => {
                                onSearch('');
                                if (typeof onClearSearch === 'function') onClearSearch();
                            }}
                            title="Clear search"
                        >
                            <X size={14} />
                        </button>
                    )}
                    {remoteSearching && (
                        <span className="remote-searching" title="Remote search running">
                            <Loader size={14} className="spin" />
                        </span>
                    )}
                </div>

                <div className="header-actions">
                    <WeatherWidget />
                    <button
                        className="theme-toggle"
                        onClick={() => { if (typeof onToggleTheme === 'function') onToggleTheme(); }}
                        aria-label="Toggle theme"
                        aria-pressed={isDark}
                    >
                        {isDark ? <Sun size={24} /> : <Moon size={24} />}
                    </button>
                    <button
                        className="settings-btn"
                        onClick={onStatsClick}
                        aria-label="Stats"
                        title="পড়ার পরিসংখ্যান"
                    >
                        <PieChart size={24} />
                    </button>
                    <button
                        className="settings-btn"
                        onClick={onSettingsClick}
                        aria-label="Settings"
                    >
                        <SettingsIcon size={24} />
                    </button>
                </div>
            </div>
        </header >
    );
};

export default Header;
