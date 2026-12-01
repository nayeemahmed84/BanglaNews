import { useState, useEffect } from 'react';
import { getMetrics, getMetricRating, type TrackedMetricName } from '../services/performance';
import './PerformanceDashboard.css';

interface MetricCardItem {
  key: TrackedMetricName;
  label: string;
  value: number | null;
  rating: string;
  color: string;
}

const METRIC_KEYS: Array<{ key: TrackedMetricName; label: string }> = [
  { key: 'lcp', label: 'LCP' },
  { key: 'fcp', label: 'FCP' },
  { key: 'cls', label: 'CLS' },
  { key: 'inp', label: 'INP' },
  { key: 'ttfb', label: 'TTFB' },
];

const getRatingColor = (rating: string): string => {
  if (rating === 'good') return '#059669';
  if (rating === 'needs-improvement') return '#d97706';
  if (rating === 'poor') return '#dc2626';
  return '#64748b';
};

export const PerformanceDashboard = () => {
  const [items, setItems] = useState<MetricCardItem[]>([]);

  useEffect(() => {
    const refresh = () => {
      const m = getMetrics();
      setItems(
        METRIC_KEYS.map(({ key, label }) => {
          const val = m[key];
          const rating = val !== null ? getMetricRating(key, val) : 'pending';
          return {
            key,
            label,
            value: val,
            rating,
            color: getRatingColor(rating),
          };
        })
      );
    };

    refresh();
    window.addEventListener('web-vital', refresh);
    const interval = setInterval(refresh, 5000);
    return () => {
      window.removeEventListener('web-vital', refresh);
      clearInterval(interval);
    };
  }, []);

  return (
    <div className="performance-dashboard">
      <h4>Web Vitals</h4>
      <div className="metrics-grid">
        {items.map(({ key, label, value, rating, color }) => (
          <div key={key} className="metric-card">
            <div className="metric-name">{label}</div>
            <div className="metric-value" style={{ color }}>
              {value === null
                ? '—'
                : key === 'cls'
                  ? value.toFixed(3)
                  : `${Math.round(value)} ms`}
            </div>
            <div className="metric-rating" style={{ backgroundColor: color }}>
              {rating}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default PerformanceDashboard;
