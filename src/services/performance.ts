import { onCLS, onFCP, onLCP, onTTFB, onINP, type Metric } from 'web-vitals';
import { logger } from './logger';

export interface PerformanceMetrics {
  cls: number | null;
  fcp: number | null;
  lcp: number | null;
  ttfb: number | null;
  inp: number | null;
  timestamp: number;
}

export type MetricRating = 'good' | 'needs-improvement' | 'poor';

const metrics: PerformanceMetrics = {
  cls: null,
  fcp: null,
  lcp: null,
  ttfb: null,
  inp: null,
  timestamp: Date.now(),
};

export const METRIC_THRESHOLDS = {
  cls: { good: 0.1, needsImprovement: 0.25 },
  fcp: { good: 1800, needsImprovement: 3000 },
  lcp: { good: 2500, needsImprovement: 4000 },
  ttfb: { good: 800, needsImprovement: 1800 },
  inp: { good: 200, needsImprovement: 500 },
} as const;

export type TrackedMetricName = keyof typeof METRIC_THRESHOLDS;

export function getMetricRating(name: TrackedMetricName, value: number): MetricRating {
  const t = METRIC_THRESHOLDS[name];
  if (value <= t.good) return 'good';
  if (value <= t.needsImprovement) return 'needs-improvement';
  return 'poor';
}

function recordMetric(metric: Metric): void {
  const key = metric.name.toLowerCase() as TrackedMetricName;
  if (!(key in METRIC_THRESHOLDS)) return;

  const rating = getMetricRating(key, metric.value);
  metrics[key] = metric.value;
  metrics.timestamp = Date.now();

  if (import.meta.env?.DEV) {
    logger.info(`Web Vital: ${metric.name}`, {
      value: metric.value,
      rating,
      delta: metric.delta,
      id: metric.id,
    });
  }

  const endpoint = import.meta.env?.VITE_ANALYTICS_ENDPOINT as string | undefined;
  if (endpoint && typeof fetch === 'function') {
    const conn = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: metric.name,
        value: metric.value,
        rating,
        delta: metric.delta,
        id: metric.id,
        page: window.location.pathname,
        timestamp: Date.now(),
        connection: conn?.effectiveType,
      }),
      keepalive: true,
    }).catch(() => {});
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('web-vital', { detail: { ...metric, rating } }));
  }
}

const measureResourceTiming = (): void => {
  if (typeof window === 'undefined' || !('PerformanceObserver' in window)) return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.entryType === 'resource') {
          const resource = entry as PerformanceResourceTiming;
          if (resource.duration > 1000) {
            logger.warn('Slow resource detected', {
              name: resource.name,
              durationMs: Math.round(resource.duration),
              transferSize: resource.transferSize,
              type: resource.initiatorType,
            });
          }
        }
      }
    });
    observer.observe({ entryTypes: ['resource'] });
  } catch {
    logger.debug('Resource timing observer not supported');
  }
};

const measureNavigationTiming = (): void => {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return;
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (!nav) return;
  logger.info('Navigation timing', {
    dns: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
    tcp: Math.round(nav.connectEnd - nav.connectStart),
    ttfb: Math.round(nav.responseStart - nav.requestStart),
    domInteractive: Math.round(nav.domInteractive - nav.fetchStart),
    domComplete: Math.round(nav.domComplete - nav.fetchStart),
  });
};

let monitoringInitialized = false;

export const initPerformanceMonitoring = (): void => {
  if (monitoringInitialized) return;
  if (typeof window === 'undefined' || import.meta.env?.MODE === 'test') return;
  monitoringInitialized = true;

  onCLS(recordMetric);
  onFCP(recordMetric);
  onLCP(recordMetric);
  onTTFB(recordMetric);
  onINP(recordMetric);

  measureResourceTiming();
  measureNavigationTiming();
};

export const getMetrics = (): PerformanceMetrics => ({ ...metrics });

export const markStart = (name: string): void => {
  if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
    performance.mark(`${name}-start`);
  }
};

export const markEnd = (name: string): number => {
  if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return 0;
  try {
    performance.mark(`${name}-end`);
    performance.measure(name, `${name}-start`, `${name}-end`);
    const entries = performance.getEntriesByName(name);
    const duration = entries[entries.length - 1]?.duration ?? 0;
    logger.debug(`Performance: ${name}`, { durationMs: Math.round(duration * 100) / 100 });
    return duration;
  } catch {
    return 0;
  }
};
