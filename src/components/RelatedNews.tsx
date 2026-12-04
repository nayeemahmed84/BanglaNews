import React, { useMemo } from 'react';
import { formatPublicationTime } from '../utils/dateUtils';
import { computeRelatedArticles } from '../utils/relatedNews';
import type { NewsArticle } from '../types';
import './RelatedNews.css';

interface RelatedNewsProps {
    currentNews: NewsArticle;
    allNews: NewsArticle[];
    onArticleClick: (article: NewsArticle) => void;
}

const RelatedNews = ({ currentNews, allNews, onArticleClick }: RelatedNewsProps) => {
    const related = useMemo(
        () => computeRelatedArticles(currentNews, allNews, 4),
        [currentNews, allNews]
    );

    if (related.length === 0) return null;

    return (
        <div className="related-news-section">
            <h3 className="related-title">আরও পড়ুন</h3>
            <div className="related-grid">
                {related.map((item) => (
                    <button
                        type="button"
                        key={item.id}
                        className="related-card"
                        onClick={() => onArticleClick(item)}
                    >
                        <div className="related-image">
                            <img
                                src={item.image || '/placeholder-news.jpg'}
                                alt={item.title}
                                loading="lazy"
                                onError={(e) => {
                                    const img = e.currentTarget;
                                    if (img.src !== window.location.origin + '/placeholder-news.jpg') {
                                        img.src = '/placeholder-news.jpg';
                                    }
                                }}
                            />
                        </div>
                        <div className="related-content">
                            <span className="related-source" style={{ color: item.sourceColor }}>
                                {item.source}
                            </span>
                            <h4 className="related-headline">{item.title}</h4>
                            <span className="related-time">
                                {formatPublicationTime(item.pubDate, item.isDateUnknown, 'bn-BD', item.cachedAt ?? item.fetchedAt ?? Date.now())}
                            </span>
                        </div>
                    </button>
                ))}
            </div>
        </div>
    );
};

export default React.memo(RelatedNews);
