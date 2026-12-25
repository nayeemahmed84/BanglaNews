import { useEffect, useMemo, useRef, useState } from 'react';
import { X, BookOpen, Award, Zap, PieChart as PieIcon, AlertTriangle, RotateCcw, Sparkles } from 'lucide-react';
import { computeReadingStats, createEmptyHistory } from '../services/readingHistory';
import {
    generateWeeklyReadingInsights,
    type WeeklyReadingInsightsPayload,
} from '../services/localAi/intelligenceFeatures';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import type { NewsArticle, ReadingHistory } from '../types';
import './StatsModal.css';

interface StatsModalProps {
    isOpen: boolean;
    onClose: () => void;
    readingHistory?: ReadingHistory | null;
    allNews?: NewsArticle[];
    historyCorrupted?: boolean;
    onRecoverHistory?: () => void;
}

const StatsModal = ({ isOpen, onClose, readingHistory, allNews = [], historyCorrupted = false, onRecoverHistory }: StatsModalProps) => {
    const modalRef = useRef<HTMLDivElement>(null);
    useModalFocusTrap(isOpen, modalRef, onClose);
    const [insights, setInsights] = useState<WeeklyReadingInsightsPayload | null>(null);

    const stats = useMemo(
        () => computeReadingStats(readingHistory || createEmptyHistory()),
        [readingHistory]
    );

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        void generateWeeklyReadingInsights(readingHistory, allNews)
            .then((res) => {
                if (!cancelled) setInsights(res);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [isOpen, readingHistory, allNews]);

    if (!isOpen) return null;

    const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884d8'];

    return (
        <div className="stats-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
            <div
                ref={modalRef}
                className="stats-modal fade-in"
                role="dialog"
                aria-modal="true"
                aria-label="আপনার পড়ার পরিসংখ্যান"
                tabIndex={-1}
            >
                <div className="stats-header">
                    <h2><PieIcon className="icon-gap" /> আপনার পড়ার পরিসংখ্যান</h2>
                    <button className="close-btn" onClick={onClose} aria-label="পরিসংখ্যান বন্ধ করুন"><X size={24} /></button>
                </div>

                {historyCorrupted && (
                    <div className="history-recovery-banner" role="alert">
                        <div className="history-recovery-text">
                            <AlertTriangle size={18} />
                            <span>সংরক্ষিত পড়ার ইতিহাসে ত্রুটি পাওয়া গেছে। পরিসংখ্যান ঠিক করতে ইতিহাস রিসেট করতে পারেন।</span>
                        </div>
                        {typeof onRecoverHistory === 'function' && (
                            <button type="button" className="action-btn danger" onClick={onRecoverHistory}>
                                <RotateCcw size={16} />
                                ইতিহাস রিসেট করুন
                            </button>
                        )}
                    </div>
                )}

                <div className="stats-grid">
                    {/* Key Metrics Cards */}
                    <div className="stat-card blue">
                        <BookOpen size={24} />
                        <div className="stat-value">{stats.totalRead}</div>
                        <div className="stat-label">মোট পড়া হয়েছে</div>
                    </div>

                    <div className="stat-card purple">
                        <Award size={24} />
                        <div className="stat-value text-sm">{stats.level}</div>
                        <div className="stat-label">আপনার লেভেল</div>
                    </div>

                    <div className="stat-card orange">
                        <Zap size={24} />
                        <div className="stat-value text-sm">{stats.favoriteSource.name}</div>
                        <div className="stat-label">প্রিয় উৎস</div>
                    </div>
                </div>

                {/* Heatmap Section */}
                <div className="heatmap-section">
                    <h3>পড়ার ধারাবাহিকতা (গত ১২ সপ্তাহ)</h3>
                    <ReadingHeatmap activity={stats.activityLog} />
                </div>

                {insights && (
                    <div className="heatmap-section" role="region" aria-label="সাপ্তাহিক AI পাঠ-বিশ্লেষণ">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                            <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
                                <Sparkles size={16} /> সাপ্তাহিক AI পাঠ-বিশ্লেষণ
                            </h3>
                            <span style={{ fontSize: '0.75rem', opacity: 0.7 }}>{insights.provider}</span>
                        </div>
                        <p style={{ margin: '0 0 10px', fontSize: '0.9rem', lineHeight: 1.55 }}>{insights.reflection}</p>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: '0.8rem' }}>
                            <span>বৈচিত্র্য স্কোর: <strong>{insights.sourceDiversityScore}%</strong></span>
                            <span>• ইতিবাচক: <strong>{insights.moodBreakdown.uplifting}</strong></span>
                            <span>• তথ্যমূলক: <strong>{insights.moodBreakdown.informative}</strong></span>
                            <span>• উদ্বেগজনক: <strong>{insights.moodBreakdown.distressing}</strong></span>
                        </div>
                        {insights.blindSpots.length > 0 && (
                            <p style={{ margin: '8px 0 0', fontSize: '0.8rem', opacity: 0.85 }}>
                                মিস হওয়া বিভাগসমূহ (Blind spots): <strong>{insights.blindSpots.join(', ')}</strong>
                            </p>
                        )}
                    </div>
                )}

                {/* Chart Section */}
                <div className="chart-section">
                    <h3>পছন্দের বিষয়সমূহ</h3>
                    {stats.categoryData.length > 0 ? (
                        <div className="chart-container">
                            <CategoryDonutChart data={stats.categoryData} colors={COLORS} />
                            <div className="legend">
                                {stats.categoryData.map((entry: { name: string; value: number }, index: number) => (
                                    <div key={index} className="legend-item">
                                        <div className="legend-color" style={{ background: COLORS[index % COLORS.length] }}></div>
                                        <span>{entry.name} ({entry.value})</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <div className="empty-stats">
                            <p>এখনও পর্যাপ্ত তথ্য নেই। আরও কিছু খবর পড়ুন!</p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

interface CategoryDonutChartProps {
    data: Array<{ name: string; value: number }>;
    colors: string[];
}

const CategoryDonutChart = ({ data, colors }: CategoryDonutChartProps) => {
    const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
    const total = useMemo(() => data.reduce((sum, item) => sum + item.value, 0), [data]);

    const radius = 70;
    const strokeWidth = 20;
    const circumference = 2 * Math.PI * radius;
    const gap = data.length > 1 ? 4 : 0;

    let accumulatedOffset = 0;
    const slices = data.map((item, idx) => {
        const fraction = total > 0 ? item.value / total : 0;
        const segmentLength = Math.max(0, fraction * circumference - gap);
        const offset = -accumulatedOffset;
        accumulatedOffset += fraction * circumference;
        return {
            ...item,
            color: colors[idx % colors.length],
            strokeDasharray: `${segmentLength} ${circumference - segmentLength}`,
            strokeDashoffset: offset
        };
    });

    const activeSlice = hoveredIdx !== null ? slices[hoveredIdx] : null;

    return (
        <div
            data-testid="chart"
            style={{ width: '100%', height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
            <svg viewBox="0 0 200 200" width="200" height="200" role="img" aria-label="পছন্দের বিষয়সমূহের চার্ট">
                <g transform="rotate(-90 100 100)">
                    {slices.map((slice, idx) => (
                        <circle
                            key={slice.name}
                            cx="100"
                            cy="100"
                            r={radius}
                            fill="transparent"
                            stroke={slice.color}
                            strokeWidth={hoveredIdx === idx ? strokeWidth + 4 : strokeWidth}
                            strokeDasharray={slice.strokeDasharray}
                            strokeDashoffset={slice.strokeDashoffset}
                            style={{ cursor: 'pointer', transition: 'stroke-width 0.15s ease' }}
                            onMouseEnter={() => setHoveredIdx(idx)}
                            onMouseLeave={() => setHoveredIdx(null)}
                        >
                            <title>{`${slice.name}: ${slice.value} টি`}</title>
                        </circle>
                    ))}
                </g>
                <text
                    x="100"
                    y="95"
                    textAnchor="middle"
                    fill="currentColor"
                    style={{ fontSize: '20px', fontWeight: 700 }}
                >
                    {activeSlice ? `${activeSlice.value} টি` : `${total}`}
                </text>
                <text
                    x="100"
                    y="116"
                    textAnchor="middle"
                    fill="currentColor"
                    style={{ fontSize: '12px', opacity: 0.72 }}
                >
                    {activeSlice ? activeSlice.name : 'মোট'}
                </text>
            </svg>
        </div>
    );
};

interface ReadingHeatmapProps {
    activity: Record<string, string[]>;
}

const ReadingHeatmap = ({ activity }: ReadingHeatmapProps) => {
    const data = useMemo(() => {
        const weeks: Array<Array<{ date: string; count: number }>> = [];
        const today = new Date();
        // Go back 11 weeks + current week = 12 weeks
        const startDate = new Date(today);
        startDate.setDate(today.getDate() - (11 * 7) - today.getDay());

        for (let w = 0; w < 12; w++) {
            const week: Array<{ date: string; count: number }> = [];
            for (let d = 0; d < 7; d++) {
                const date = new Date(startDate);
                date.setDate(startDate.getDate() + (w * 7) + d);
                const dateStr = date.toISOString().split('T')[0];
                const count = activity[dateStr] ? activity[dateStr].length : 0;
                week.push({ date: dateStr, count });
            }
            weeks.push(week);
        }
        return weeks;
    }, [activity]);

    const getIntensity = (count: number) => {
        if (count === 0) return 'level-0';
        if (count <= 2) return 'level-1';
        if (count <= 5) return 'level-2';
        if (count <= 10) return 'level-3';
        return 'level-4';
    };

    return (
        <div className="heatmap-container">
            <div className="heatmap-grid">
                {data.map((week, wIdx) => (
                    <div key={wIdx} className="heatmap-week">
                        {week.map((day, dIdx) => (
                            <div
                                key={dIdx}
                                className={`heatmap-day ${getIntensity(day.count)}`}
                                title={`${day.date}: ${day.count} টি পঠিত`}
                            ></div>
                        ))}
                    </div>
                ))}
            </div>
            <div className="heatmap-legend">
                <span>কম</span>
                <div className="legend-cells">
                    <div className="legend-cell level-0"></div>
                    <div className="legend-cell level-1"></div>
                    <div className="legend-cell level-2"></div>
                    <div className="legend-cell level-3"></div>
                    <div className="legend-cell level-4"></div>
                </div>
                <span>বেশি</span>
            </div>
        </div>
    );
};

export default StatsModal;
