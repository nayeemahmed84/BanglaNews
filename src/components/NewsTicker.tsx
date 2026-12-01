import { Zap } from 'lucide-react';
import type { NewsArticle } from '../types';
import './NewsTicker.css';

interface NewsTickerProps {
    news?: NewsArticle[];
    onNewsClick: (item: NewsArticle) => void;
}

const NewsTicker = ({ news = [], onNewsClick }: NewsTickerProps) => {
    if (!news || news.length === 0) return null;

    // Filter top 10 recent news for the ticker
    const tickerNews = news.slice(0, 10);

    return (
        <div className="news-ticker-container">
            <div className="ticker-label">
                <Zap size={14} fill="currentColor" />
                <span>ব্রেকিং নিউজ</span>
            </div>
            <div className="ticker-wrapper">
                <div className="ticker-content">
                    {tickerNews.map((item, index) => (
                        <button
                            type="button"
                            key={`ticker-${item.id}-${index}`}
                            className="ticker-item"
                            onClick={() => onNewsClick(item)}
                        >
                            <span className="ticker-source">[{item.source}]</span>
                            <span className="ticker-title">{item.title}</span>
                            <span className="ticker-separator" aria-hidden="true">•</span>
                        </button>
                    ))}
                    {/* Duplicate for seamless visual scrolling (hidden from keyboard & screen readers) */}
                    {tickerNews.map((item, index) => (
                        <span
                            key={`ticker-dup-${item.id}-${index}`}
                            className="ticker-item"
                            aria-hidden="true"
                            onClick={() => onNewsClick(item)}
                        >
                            <span className="ticker-source">[{item.source}]</span>
                            <span className="ticker-title">{item.title}</span>
                            <span className="ticker-separator">•</span>
                        </span>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default NewsTicker;
