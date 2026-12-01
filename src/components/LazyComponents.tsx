import { lazy } from 'react';

export const LazyNewsModal = lazy(() => import('./NewsModal'));
export const LazySettings = lazy(() => import('./Settings'));
export const LazyStatsModal = lazy(() => import('./StatsModal'));
export const LazyDailyDigest = lazy(() => import('./DailyDigest'));
export const LazyShareCard = lazy(() => import('./ShareCard'));
export const LazyTopicManager = lazy(() => import('./TopicManager'));
export const LazyKeyboardShortcuts = lazy(() => import('./KeyboardShortcuts'));

export const preloadNewsModal = () => import('./NewsModal');
export const preloadSettings = () => import('./Settings');
export const preloadStats = () => import('./StatsModal');
export const preloadDailyDigest = () => import('./DailyDigest');
