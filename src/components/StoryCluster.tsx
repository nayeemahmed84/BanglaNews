import React, { useState } from 'react';
import NewsCard from './NewsCard';
import { ChevronDown, ChevronUp, Layers, CheckCheck, Check } from 'lucide-react';
import { formatPublicationTime } from '../utils/dateUtils';
import type { NewsArticle } from '../types';
import './StoryCluster.css';

export interface NewsCluster {
    primary: NewsArticle;
    related?: NewsArticle[];
    count: number;
    sources?: string[];
}

interface StoryClusterProps {
    cluster: NewsCluster;
    isRead?: boolean;
    readIds?: Set<string>;
    isBookmarked?: boolean;
    onToggleBookmark?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    onArticleClick: (article: NewsArticle) => void;
    onMarkAllRead?: (cluster: NewsCluster) => void;
}

const StoryCluster = ({
    cluster,
    isRead,
    readIds,
    isBookmarked,
    onToggleBookmark,
    onArticleClick,
    onMarkAllRead
}: StoryClusterProps) => {
    const [isExpanded, setIsExpanded] = useState(true);
    const { primary, related = [], count, sources = [] } = cluster;

    const allArticles = [primary, ...related].filter(Boolean);
    const hasReadSet = readIds instanceof Set;
    const isPrimaryRead = hasReadSet ? readIds.has(primary.id) : Boolean(isRead);
    const unreadCount = hasReadSet
        ? allArticles.filter((item) => !readIds.has(item.id)).length
        : (isRead ? 0 : allArticles.length);
    const allRead = unreadCount === 0;
    const otherSources = sources.filter((s) => s !== primary.source);

    const handleMarkAllRead = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!allRead && typeof onMarkAllRead === 'function') {
            onMarkAllRead(cluster);
        }
    };

    return (
        <div className={`story-cluster ${isExpanded ? 'expanded' : ''} ${allRead ? 'all-read' : ''}`}>
            <div className="cluster-header">
                <button
                    type="button"
                    className="cluster-header-toggle"
                    onClick={() => setIsExpanded(!isExpanded)}
                    aria-expanded={isExpanded}
                >
                    <div className="cluster-badge">
                        <Layers size={14} />
                        <span>{primary.source} এবং আরও {count - 1}টি উৎস</span>
                    </div>
                    {otherSources.length > 0 && (
                        <div className="cluster-sources">
                            অন্যান্য: {otherSources.join(', ')}
                        </div>
                    )}
                    <span className="expand-btn" aria-hidden="true">
                        {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                    </span>
                </button>

                {typeof onMarkAllRead === 'function' && (
                    <button
                        type="button"
                        className={`cluster-mark-read-btn ${allRead ? 'is-read' : ''}`}
                        onClick={handleMarkAllRead}
                        disabled={allRead}
                        title={
                            allRead
                                ? 'এই কার্ডের সব সংবাদ পঠিত হয়েছে'
                                : 'এই কার্ডের সব সংবাদ পঠিত হিসেবে চিহ্নিত করুন'
                        }
                        aria-label={
                            allRead
                                ? 'এই কার্ডের সব সংবাদ পঠিত হয়েছে'
                                : 'সবগুলো পঠিত হিসেবে চিহ্নিত করুন'
                        }
                        aria-pressed={allRead}
                    >
                        <CheckCheck size={15} />
                        <span>{allRead ? 'সব পঠিত' : 'সব পঠিত করুন'}</span>
                    </button>
                )}
            </div>

            <div className="primary-article">
                <NewsCard
                    news={primary}
                    isRead={isPrimaryRead}
                    isBookmarked={isBookmarked}
                    onToggleBookmark={onToggleBookmark}
                    onClick={() => onArticleClick(primary)}
                />
            </div>

            {isExpanded && (
                <div className="related-articles fade-in">
                    {related.map((item, idx) => {
                        const itemRead = hasReadSet ? readIds.has(item.id) : Boolean(isRead);
                        return (
                            <button
                                type="button"
                                key={item.id + '-' + idx}
                                className={`related-item ${itemRead ? 'read' : ''}`}
                                onClick={() => onArticleClick(item)}
                            >
                                <div className="related-meta">
                                    <span className="related-source" style={{ color: item.sourceColor }}>
                                        {item.source}
                                    </span>
                                    <span className="related-dot">•</span>
                                    <span className="related-time">
                                        {formatPublicationTime(item.pubDate, item.isDateUnknown, 'bn-BD')}
                                    </span>
                                    {itemRead && (
                                        <span className="related-read-tag">
                                            <Check size={11} />
                                            পঠিত
                                        </span>
                                    )}
                                </div>
                                <h4 className="related-title">{item.title}</h4>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default StoryCluster;
