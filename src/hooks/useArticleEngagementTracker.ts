import { useEffect, useRef, type RefObject } from 'react';
import type { NewsArticle } from '../types';
import type { ArticleEngagementSignal } from '../services/interestProfile';

const IDLE_THRESHOLD_MS = 25_000;
const TICK_INTERVAL_MS = 1_000;

interface UseArticleEngagementTrackerOptions {
  article: NewsArticle;
  scrollContainerRef: RefObject<HTMLElement | null>;
  expectedReadMs: number;
  isLoading?: boolean;
  isBookmarked?: boolean;
  savedOffline?: boolean;
  onSessionComplete?: (signal: ArticleEngagementSignal) => void;
}

/**
 * Tracks real reading behavior while an article is open in NewsModal:
 * - Active focused reading time (pauses when tab hidden, window blurred, or user idle > 25s)
 * - Maximum scroll depth through the article
 * - Focus interruptions (blur / tab switch count)
 * - Explicit signals (bookmark / offline save)
 *
 * Emits one finalized `ArticleEngagementSignal` when the article closes or switches.
 */
export function useArticleEngagementTracker({
  article,
  scrollContainerRef,
  expectedReadMs,
  isLoading = false,
  isBookmarked,
  savedOffline,
  onSessionComplete,
}: UseArticleEngagementTrackerOptions): void {
  const latestPropsRef = useRef({
    article,
    expectedReadMs,
    isLoading: Boolean(isLoading),
    isBookmarked: Boolean(isBookmarked),
    savedOffline: Boolean(savedOffline),
    onSessionComplete,
  });

  useEffect(() => {
    latestPropsRef.current = {
      article,
      expectedReadMs,
      isLoading: Boolean(isLoading),
      isBookmarked: Boolean(isBookmarked),
      savedOffline: Boolean(savedOffline),
      onSessionComplete,
    };
  }, [article, expectedReadMs, isLoading, isBookmarked, savedOffline, onSessionComplete]);

  useEffect(() => {
    const startTime = Date.now();
    let lastTickAt = startTime;
    let lastActivityAt = startTime;
    let activeReadMs = 0;
    let maxScrollDepth = 0;
    let blurCount = 0;
    let isWindowFocused = typeof document !== 'undefined' ? document.hasFocus() : true;
    let isVisible = typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
    let emitted = false;

    const isActivelyReading = (now: number) =>
      isVisible && isWindowFocused && now - lastActivityAt <= IDLE_THRESHOLD_MS;

    const flushActiveDelta = (now: number = Date.now()) => {
      const delta = Math.max(0, now - lastTickAt);
      if (delta > 0 && isActivelyReading(now)) {
        activeReadMs += Math.min(delta, TICK_INTERVAL_MS * 2);
      }
      lastTickAt = now;
    };

    const measureScrollDepth = () => {
      if (latestPropsRef.current.isLoading) return;
      const el = scrollContainerRef.current;
      if (!el) return;
      const { scrollTop, clientHeight, scrollHeight } = el;
      if (scrollHeight <= 0) return;
      if (scrollHeight <= clientHeight + 24) {
        // Short article that fits on one screen: infer depth from active reading progress
        const expected = Math.max(15_000, latestPropsRef.current.expectedReadMs);
        const inferred = Math.min(1, activeReadMs / (expected * 0.4));
        if (inferred > maxScrollDepth) {
          maxScrollDepth = inferred;
        }
        return;
      }
      const depth = Math.min(1, Math.max(0, (scrollTop + clientHeight) / scrollHeight));
      if (depth > maxScrollDepth) {
        maxScrollDepth = depth;
      }
    };

    const markActivity = () => {
      const now = Date.now();
      flushActiveDelta(now);
      lastActivityAt = now;
    };

    const handleScroll = () => {
      markActivity();
      measureScrollDepth();
    };

    const handleBlur = () => {
      flushActiveDelta();
      if (isWindowFocused) {
        isWindowFocused = false;
        blurCount += 1;
      }
    };

    const handleFocus = () => {
      const now = Date.now();
      lastTickAt = now;
      lastActivityAt = now;
      isWindowFocused = true;
    };

    const handleVisibilityChange = () => {
      const now = Date.now();
      if (document.visibilityState !== 'visible') {
        flushActiveDelta(now);
        if (isVisible) {
          isVisible = false;
          blurCount += 1;
        }
      } else {
        lastTickAt = now;
        lastActivityAt = now;
        isVisible = true;
      }
    };

    const emitSession = () => {
      if (emitted) return;
      emitted = true;
      const now = Date.now();
      flushActiveDelta(now);
      measureScrollDepth();

      const {
        article: currentArticle,
        expectedReadMs: currentExpected,
        isBookmarked: currentBookmarked,
        savedOffline: currentOffline,
        onSessionComplete: cb,
      } = latestPropsRef.current;

      if (typeof cb === 'function') {
        cb({
          article: currentArticle,
          activeReadMs,
          totalOpenMs: Math.max(activeReadMs, now - startTime),
          expectedReadMs: currentExpected,
          maxScrollDepth,
          blurCount,
          bookmarked: currentBookmarked,
          savedOffline: currentOffline,
          timestamp: now,
        });
      }
    };

    const intervalId = window.setInterval(() => {
      flushActiveDelta();
      measureScrollDepth();
    }, TICK_INTERVAL_MS);

    const scrollEl = scrollContainerRef.current;
    scrollEl?.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('mousemove', markActivity, { passive: true });
    window.addEventListener('keydown', markActivity, { passive: true });
    window.addEventListener('wheel', markActivity, { passive: true });
    window.addEventListener('touchstart', markActivity, { passive: true });
    window.addEventListener('pagehide', emitSession);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Initial depth snapshot after content settles
    const initialMeasureTimer = window.setTimeout(measureScrollDepth, 400);

    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(initialMeasureTimer);
      scrollEl?.removeEventListener('scroll', handleScroll);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('mousemove', markActivity);
      window.removeEventListener('keydown', markActivity);
      window.removeEventListener('wheel', markActivity);
      window.removeEventListener('touchstart', markActivity);
      window.removeEventListener('pagehide', emitSession);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      emitSession();
    };
  }, [article.id, scrollContainerRef]);
}
