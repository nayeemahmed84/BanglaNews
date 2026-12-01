import { describe, it, expect } from 'vitest';
import { getMetricRating, getMetrics, markStart, markEnd } from './performance';

describe('performance monitoring service', () => {
  it('rates Web Vitals metrics accurately against thresholds', () => {
    expect(getMetricRating('lcp', 2000)).toBe('good');
    expect(getMetricRating('lcp', 3200)).toBe('needs-improvement');
    expect(getMetricRating('lcp', 5000)).toBe('poor');

    expect(getMetricRating('cls', 0.05)).toBe('good');
    expect(getMetricRating('cls', 0.2)).toBe('needs-improvement');
    expect(getMetricRating('cls', 0.4)).toBe('poor');
  });

  it('returns metrics snapshot and measures custom marks', () => {
    const snapshot = getMetrics();
    expect(snapshot).toHaveProperty('lcp');
    expect(snapshot).toHaveProperty('fcp');
    expect(snapshot).toHaveProperty('cls');
    expect(snapshot).toHaveProperty('inp');
    expect(snapshot).toHaveProperty('ttfb');

    markStart('test-op');
    const duration = markEnd('test-op');
    expect(duration).toBeGreaterThanOrEqual(0);
  });
});
