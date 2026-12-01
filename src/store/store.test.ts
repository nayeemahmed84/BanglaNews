import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from './index';
import { hydrateStore } from './hydration';
import { configureDatabase, resetDatabaseForTests } from '../services/database/index';
import { saveSettings } from '../services/database/repositories/preferencesRepository';
import { replaceBookmarks } from '../services/database/repositories/bookmarksRepository';
import { replaceFollowedTopics } from '../services/database/repositories/followedTopicsRepository';
import type { NewsArticle, NewsSource } from '../types';

const makeArticle = (id: string, pubDate: Date): NewsArticle => ({
  id,
  title: `Article ${id}`,
  link: `https://example.com/${id}`,
  pubDate,
  isDateUnknown: false,
  content: 'Content',
  shortContent: 'Content',
  image: null,
  source: 'Test',
  sourceId: 'test',
  sourceColor: '#006a4e',
  category: 'General',
  sentiment: 'neutral',
  summary: null,
});

describe('Zustand Store', () => {
  beforeEach(() => {
    useStore.getState().resetAll();
  });

  it('merges news articles without losing images and sorts newest first', () => {
    const t1 = new Date('2026-06-01T10:00:00Z');
    const t2 = new Date('2026-06-01T12:00:00Z');

    useStore.getState().setAllNews([
      { ...makeArticle('a1', t1), image: 'https://img.test/a1.jpg' },
    ]);
    useStore.getState().mergeNews([makeArticle('a1', t1), makeArticle('a2', t2)], true);

    const { allNews } = useStore.getState();
    expect(allNews).toHaveLength(2);
    expect(allNews[0].id).toBe('a2');
    expect(allNews[0].isNew).toBe(true);
    expect(allNews[1].image).toBe('https://img.test/a1.jpg');
  });

  it('manages sources, bookmarks, and view mode cleanly', () => {
    const src: NewsSource = {
      id: 'src-1',
      name: 'Source 1',
      url: 'https://src1.test/rss',
      homepage: 'https://src1.test',
      color: '#111',
    };

    useStore.getState().addSource(src);
    expect(useStore.getState().sources).toHaveLength(1);
    expect(useStore.getState().enabledSources).toEqual(['src-1']);

    useStore.getState().toggleSource('src-1');
    expect(useStore.getState().enabledSources).toEqual([]);

    useStore.getState().toggleBookmark('art-99');
    expect(useStore.getState().bookmarks.has('art-99')).toBe(true);
    useStore.getState().toggleBookmark('art-99');
    expect(useStore.getState().bookmarks.has('art-99')).toBe(false);

    useStore.getState().toggleViewMode();
    expect(useStore.getState().viewMode).toBe('list');
  });

  it('hydrates store state from SQLite repositories', async () => {
    await resetDatabaseForTests();
    configureDatabase({ forceBackend: 'sqljs' });

    await saveSettings({ theme: 'dark', fontSize: 18, defaultCategory: 'Sports' });
    await replaceBookmarks(['bm-1', 'bm-2']);
    await replaceFollowedTopics(['ক্রিকেট']);

    await hydrateStore();

    const state = useStore.getState();
    expect(state.storageReady).toBe(true);
    expect(state.storageError).toBeNull();
    expect(state.theme).toBe('dark');
    expect(state.bookmarks.has('bm-1')).toBe(true);
    expect(state.followedTopics).toEqual(['ক্রিকেট']);

    await resetDatabaseForTests();
  });
});
