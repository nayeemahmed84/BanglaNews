import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { configureDatabase, resetDatabaseForTests } from '../services/database/index';
import { fetchNewsWithStatus } from '../services/newsService';
import {
  upsertArticles,
  getFreshCachedArticles,
  getArticleById,
} from '../services/database/repositories/articlesRepository';
import {
  recordArticleReadAsync,
  loadReadingHistoryAsync,
} from '../services/readingHistory';
import type { NewsArticle, NewsSource } from '../types';

describe('Integration: Fetch -> SQLite Store -> Read History', () => {
  beforeEach(async () => {
    await resetDatabaseForTests();
    configureDatabase({ forceBackend: 'sqljs' });
  });

  afterEach(async () => {
    await resetDatabaseForTests();
  });

  it('fetches news from sources, persists in SQLite, retrieves fresh cache, and records reading history', async () => {
    const now = new Date();
    const sources: NewsSource[] = [
      {
        id: 'source-a',
        name: 'সোর্স এ',
        url: 'https://source-a.test/rss',
        homepage: 'https://source-a.test',
        color: '#006a4e',
      },
      {
        id: 'source-b',
        name: 'সোর্স বি',
        url: 'https://source-b.test/rss',
        homepage: 'https://source-b.test',
        color: '#dc2626',
      },
    ];

    const mockFetcher = vi.fn(async (source: NewsSource): Promise<NewsArticle[]> => {
      if (source.id === 'source-a') {
        return [
          {
            id: 'art-1',
            title: 'বাংলাদেশের অর্থনীতিতে নতুন মাইলফলক',
            link: 'https://source-a.test/news/1',
            pubDate: now,
            isDateUnknown: false,
            content: 'বিস্তারিত সংবাদ এখানে রয়েছে।',
            shortContent: 'বিস্তারিত সংবাদ...',
            image: 'https://source-a.test/img/1.jpg',
            source: source.name,
            sourceId: source.id,
            sourceColor: source.color,
            category: 'economy',
            sentiment: 'positive',
            summary: null,
          },
        ];
      }
      throw new Error('Temporary network timeout');
    });

    const result = await fetchNewsWithStatus(sources, null, {
      concurrency: 2,
      sourceFetcher: mockFetcher,
    });

    expect(result.items).toHaveLength(1);
    expect(result.failedSources).toHaveLength(1);
    expect(result.failedSources[0].sourceId).toBe('source-b');

    await upsertArticles(result.items);

    const cached = await getFreshCachedArticles({ now: now.getTime() });
    expect(cached).toHaveLength(1);
    expect(cached[0].id).toBe('art-1');

    const loaded = await getArticleById('art-1');
    expect(loaded?.title).toBe('বাংলাদেশের অর্থনীতিতে নতুন মাইলফলক');

    const initialHistory = await loadReadingHistoryAsync();
    await recordArticleReadAsync(initialHistory.history, cached[0]);
    const { history } = await loadReadingHistoryAsync();
    expect(history.records['art-1']).toBeTruthy();
    expect(history.records['art-1'].sourceId).toBe('source-a');
  });
});
