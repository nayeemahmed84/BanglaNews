import React, { useMemo, useState } from 'react';
import NewsCard from './NewsCard';
import { ChevronDown, ChevronUp, Layers, CheckCheck, Check, Sparkles, Loader2 } from 'lucide-react';
import { formatPublicationTime } from '../utils/dateUtils';
import { extractHighlightTerms, splitTextBySearchTerms } from '../utils/searchUtils';
import {
    synthesizeStoryCluster,
    type ClusterSynthesisPayload,
} from '../services/localAi/aiFeatures';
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
    onOpenPhotoCard?: (article: NewsArticle) => void;
    onMarkAllRead?: (cluster: NewsCluster) => void;
    searchQuery?: string;
}

const StoryCluster = ({
    cluster,
    isRead,
    readIds,
    isBookmarked,
    onToggleBookmark,
    onArticleClick,
    onOpenPhotoCard,
    onMarkAllRead,
    searchQuery
}: StoryClusterProps) => {
    const [isExpanded, setIsExpanded] = useState(true);
    const [showSynthesis, setShowSynthesis] = useState(false);
    const [synthesisLoading, setSynthesisLoading] = useState(false);
    const [synthesis, setSynthesis] = useState<ClusterSynthesisPayload | null>(null);
    const { primary, related = [], count, sources = [] } = cluster;
    const highlightTerms = useMemo(
        () => extractHighlightTerms(searchQuery || ''),
        [searchQuery]
    );
    const renderHighlighted = (text: string) => {
        if (!text || highlightTerms.length === 0) return text;
        const segments = splitTextBySearchTerms(text, highlightTerms);
        if (segments.length === 1 && !segments[0].matched) return text;
        return segments.map((seg, idx) =>
            seg.matched ? (
                <mark key={idx} className="search-highlight">
                    {seg.text}
                </mark>
            ) : (
                seg.text
            )
        );
    };

    const allArticles = [primary, ...related].filter(Boolean);

    const handleToggleSynthesis = async (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (showSynthesis) {
            setShowSynthesis(false);
            return;
        }
        setShowSynthesis(true);
        if (synthesis || synthesisLoading) return;
        setSynthesisLoading(true);
        try {
            const result = await synthesizeStoryCluster(allArticles);
            setSynthesis(result);
        } finally {
            setSynthesisLoading(false);
        }
    };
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

    const markAllReadButton = typeof onMarkAllRead === 'function' ? (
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
            <CheckCheck size={17} />
        </button>
    ) : null;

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
                {allArticles.length > 1 && (
                    <button
                        type="button"
                        className={`cluster-ai-btn ${showSynthesis ? 'active' : ''}`}
                        onClick={handleToggleSynthesis}
                        title="সব সূত্র মিলিয়ে একনজরে AI সারাংশ ও তুলনা দেখুন"
                        aria-expanded={showSynthesis}
                    >
                        {synthesisLoading ? (
                            <Loader2 size={13} className="spin" />
                        ) : (
                            <Sparkles size={13} />
                        )}
                        <span>AI তুলনা</span>
                    </button>
                )}
            </div>

            {showSynthesis && (
                <div className="cluster-synthesis-panel fade-in" role="region" aria-label="বহু-সূত্র AI বিশ্লেষণ">
                    <div className="cluster-synthesis-head">
                        <span className="cluster-synthesis-title">
                            <Sparkles size={14} />
                            একনজরে সব সূত্রের সারাংশ
                        </span>
                        {synthesis?.provider && (
                            <span className="cluster-synthesis-provider">{synthesis.provider}</span>
                        )}
                    </div>
                    {synthesisLoading ? (
                        <p className="cluster-synthesis-loading">সব সূত্রের প্রতিবেদন বিশ্লেষণ করা হচ্ছে...</p>
                    ) : synthesis ? (
                        <>
                            {synthesis.overview && (
                                <p className="cluster-synthesis-overview">{synthesis.overview}</p>
                            )}
                            {synthesis.keyPoints.length > 0 && (
                                <ul className="cluster-synthesis-points">
                                    {synthesis.keyPoints.map((pt, i) => (
                                        <li key={i}>{pt}</li>
                                    ))}
                                </ul>
                            )}
                            {synthesis.agreements && synthesis.agreements.length > 0 && (
                                <div className="cluster-synthesis-angles">
                                    <div className="cluster-synthesis-sublabel">সব সূত্র একমত:</div>
                                    <ul className="cluster-synthesis-points">
                                        {synthesis.agreements.map((ag, i) => (
                                            <li key={i}>{ag}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {synthesis.differences && synthesis.differences.length > 0 && (
                                <div className="cluster-synthesis-angles">
                                    <div className="cluster-synthesis-sublabel">পার্থক্য / ভিন্ন তথ্য:</div>
                                    <ul className="cluster-synthesis-points">
                                        {synthesis.differences.map((diff, i) => (
                                            <li key={i}>{diff}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {synthesis.missingContext && synthesis.missingContext.length > 0 && (
                                <div className="cluster-synthesis-angles">
                                    <div className="cluster-synthesis-sublabel">অনুপস্থিত প্রেক্ষাপট / প্রশ্ন:</div>
                                    <ul className="cluster-synthesis-points">
                                        {synthesis.missingContext.map((mc, i) => (
                                            <li key={i}>{mc}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {synthesis.factVsOpinion && (
                                <div className="cluster-synthesis-note">
                                    <strong>তথ্য বনাম মতামত:</strong> {synthesis.factVsOpinion}
                                </div>
                            )}
                            {synthesis.sourceAngles.length > 1 && (
                                <div className="cluster-synthesis-angles">
                                    <div className="cluster-synthesis-sublabel">কোন পত্রিকা কী জোর দিয়েছে:</div>
                                    {synthesis.sourceAngles.map((sa, i) => (
                                        <div key={`${sa.source}-${i}`} className="cluster-angle-row">
                                            <strong>{sa.source}:</strong> <span>{sa.angle}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    ) : null}
                </div>
            )}

            <div className="primary-article">
                <NewsCard
                    news={primary}
                    isRead={isPrimaryRead}
                    isBookmarked={isBookmarked}
                    onToggleBookmark={onToggleBookmark}
                    onOpenPhotoCard={onOpenPhotoCard}
                    onClick={() => onArticleClick(primary)}
                    topAction={markAllReadButton}
                    searchQuery={searchQuery}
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
                                        {renderHighlighted(item.source)}
                                    </span>
                                    <span className="related-dot">•</span>
                                    <span className="related-time">
                                        {formatPublicationTime(item.pubDate, item.isDateUnknown, 'bn-BD', item.cachedAt ?? item.fetchedAt ?? Date.now())}
                                    </span>
                                    {itemRead && (
                                        <span className="related-read-tag">
                                            <Check size={11} />
                                            পঠিত
                                        </span>
                                    )}
                                </div>
                                <h4 className="related-title">{renderHighlighted(item.title)}</h4>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default StoryCluster;
