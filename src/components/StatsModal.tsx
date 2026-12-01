import { useMemo, useRef } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { X, BookOpen, Award, Zap, PieChart as PieIcon, AlertTriangle, RotateCcw } from 'lucide-react';
import { computeReadingStats, createEmptyHistory } from '../services/readingHistory';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import type { ReadingHistory } from '../types';
import './StatsModal.css';

interface StatsModalProps {
    isOpen: boolean;
    onClose: () => void;
    readingHistory?: ReadingHistory | null;
    historyCorrupted?: boolean;
    onRecoverHistory?: () => void;
}

const StatsModal = ({ isOpen, onClose, readingHistory, historyCorrupted = false, onRecoverHistory }: StatsModalProps) => {
    const modalRef = useRef<HTMLDivElement>(null);
    useModalFocusTrap(isOpen, modalRef, onClose);

    const stats = useMemo(
        () => computeReadingStats(readingHistory || createEmptyHistory()),
        [readingHistory]
    );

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

                {/* Chart Section */}
                <div className="chart-section">
                    <h3>পছন্দের বিষয়সমূহ</h3>
                    {stats.categoryData.length > 0 ? (
                        <div className="chart-container">
                            <ResponsiveContainer width="100%" height={250}>
                                <PieChart>
                                    <Pie
                                        data={stats.categoryData}
                                        cx="50%"
                                        cy="50%"
                                        innerRadius={60}
                                        outerRadius={80}
                                        paddingAngle={5}
                                        dataKey="value"
                                    >
                                        {stats.categoryData.map((_entry: { name: string; value: number }, index: number) => (
                                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                        ))}
                                    </Pie>
                                    <Tooltip
                                        formatter={(value, name) => [`${value} টি`, name]}
                                        contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}
                                    />
                                </PieChart>
                            </ResponsiveContainer>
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
