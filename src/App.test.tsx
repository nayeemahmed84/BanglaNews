import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import type { AppSettings, NewsArticle } from './types';

const sampleArticles = [
  {
    id: 'unread-old',
    title: 'পুরনো অপঠিত খবর',
    pubDate: '2026-11-30T08:00:00Z',
    isDateUnknown: false,
    image: '',
    source: 'প্রথম আলো',
    sourceId: 'prothom-alo',
    sourceColor: '#ed1c24',
    category: 'Bangladesh',
    content: 'বিবরণ ১',
    link: 'https://example.com/1',
  },
  {
    id: 'unread-new',
    title: 'নতুন অপঠিত খবর',
    pubDate: '2026-11-30T12:00:00Z',
    isDateUnknown: false,
    image: '',
    source: 'বিবিসি বাংলা',
    sourceId: 'bbc-bangla',
    sourceColor: '#bb1919',
    category: 'International',
    content: 'বিবরণ ২',
    link: 'https://example.com/2',
  },
  {
    id: 'read-old',
    title: 'পুরনো পঠিত খবর',
    pubDate: '2026-11-30T07:00:00Z',
    isDateUnknown: false,
    image: '',
    source: 'ডেইলি স্টার',
    sourceId: 'daily-star',
    sourceColor: '#1d4ed8',
    category: 'Business',
    content: 'বিবরণ ৩',
    link: 'https://example.com/3',
  },
  {
    id: 'read-new',
    title: 'নতুন পঠিত খবর',
    pubDate: '2026-11-30T11:00:00Z',
    isDateUnknown: false,
    image: '',
    source: 'যুগান্তর',
    sourceId: 'jugantor',
    sourceColor: '#047857',
    category: 'Sports',
    content: 'বিবরণ ৪',
    link: 'https://example.com/4',
  },
];

let mockHistory: { version: number; records: Record<string, { id: string; readAt: string; dateKey: string }> } = {
  version: 1,
  records: {
    'read-old': { id: 'read-old', readAt: '2026-11-30T09:00:00Z', dateKey: '2026-11-30' },
    'read-new': { id: 'read-new', readAt: '2026-11-30T11:30:00Z', dateKey: '2026-11-30' },
  },
};

vi.mock('./services/database/index.js', () => ({
  getDatabase: vi.fn().mockResolvedValue({}),
}));

vi.mock('./services/database/legacyCutover.js', () => ({
  runLegacyStorageCutover: vi.fn().mockResolvedValue({
    migrated: false,
    historyCorrupted: false,
    corruptedKeys: [],
  }),
}));

vi.mock('./services/database/repositories/preferencesRepository.js', () => ({
  PREFERENCE_KEYS: {
    VIEW_MODE: 'view_mode',
    LAST_VISIT_TIME: 'last_visit_time',
    LEGACY_USER_DATA_MIGRATED: 'legacy_user_data_migrated',
  },
  getPreference: vi.fn().mockResolvedValue(null),
  setPreference: vi.fn().mockResolvedValue(true),
  getSettings: vi.fn().mockImplementation(async (defaults) => ({
    ...defaults,
    enableClustering: false,
    autoRefresh: false,
  })),
  saveSettings: vi.fn().mockResolvedValue(true),
}));

vi.mock('./services/database/repositories/bookmarksRepository.js', () => ({
  getBookmarks: vi.fn().mockResolvedValue([]),
  toggleBookmark: vi.fn().mockResolvedValue({ bookmarks: [] }),
}));

vi.mock('./services/database/repositories/followedTopicsRepository.js', () => ({
  getFollowedTopics: vi.fn().mockResolvedValue([]),
  addFollowedTopic: vi.fn().mockResolvedValue([]),
  removeFollowedTopic: vi.fn().mockResolvedValue([]),
}));

vi.mock('./services/database/repositories/articlesRepository.js', () => ({
  getFreshCachedArticles: vi.fn().mockImplementation(async () => sampleArticles),
  upsertArticles: vi.fn().mockResolvedValue(true),
  updateArticleImage: vi.fn().mockResolvedValue(true),
  markArticleOpened: vi.fn().mockResolvedValue(true),
  markArticlesOpened: vi.fn().mockResolvedValue(0),
  mergeFetchedArticles: vi.fn().mockImplementation((prev) => prev),
  scheduleGradualArticlePruning: vi.fn().mockReturnValue(() => {}),
}));

vi.mock('./services/newsService', () => ({
  DEFAULT_SOURCES: [
    { id: 'prothom-alo', name: 'প্রথম আলো' },
    { id: 'bbc-bangla', name: 'বিবিসি বাংলা' },
    { id: 'daily-star', name: 'ডেইলি স্টার' },
    { id: 'jugantor', name: 'যুগান্তর' },
  ],
  fetchNewsWithStatus: vi.fn().mockResolvedValue({ items: [], failedSources: [] }),
  searchAllSources: vi.fn().mockResolvedValue([]),
}));

vi.mock('./services/imageScraper', () => ({
  scrapeImagesForArticles: vi.fn().mockResolvedValue(undefined),
  pruneImageMemoryCache: vi.fn().mockReturnValue(0),
}));

vi.mock('./services/offlineStorage', () => ({
  getOfflineArticles: vi.fn().mockResolvedValue([]),
}));

vi.mock('./services/readingHistory', () => ({
  createEmptyHistory: () => ({ version: 1, records: {} }),
  loadReadingHistoryAsync: vi.fn().mockImplementation(async () => ({
    history: mockHistory,
    corrupted: false,
  })),
  recordArticleReadAsync: vi.fn().mockImplementation(async (history, article) => {
    const next = {
      version: 1,
      records: {
        ...(history?.records || {}),
        [article.id]: {
          id: article.id,
          readAt: new Date().toISOString(),
          dateKey: '2026-11-30',
        },
      },
    };
    mockHistory = next;
    return next;
  }),
  recordArticlesReadAsync: vi.fn().mockImplementation(async (history, articles) => {
    const nextRecords = { ...(history?.records || {}) };
    for (const article of articles || []) {
      if (!article?.id) continue;
      nextRecords[article.id] = {
        id: article.id,
        readAt: new Date().toISOString(),
        dateKey: '2026-11-30',
      };
    }
    const next = { version: 1, records: nextRecords };
    mockHistory = next;
    return next;
  }),
  clearReadingHistoryAsync: vi.fn().mockResolvedValue({ version: 1, records: {} }),
  getReadIdsSet: (history: { records?: Record<string, unknown> } | null | undefined) => new Set(Object.keys(history?.records || {})),
}));

vi.mock('./components/Header', () => ({
  default: () => <header data-testid="mock-header" />,
}));
vi.mock('./components/FilterBar', () => ({
  default: () => <div data-testid="mock-filter-bar" />,
}));
vi.mock('./components/TrendingBar', () => ({
  default: () => <div data-testid="mock-trending-bar" />,
}));
vi.mock('./components/NewsTicker', () => ({
  default: () => <div data-testid="mock-news-ticker" />,
}));
vi.mock('./components/NewsModal', () => ({
  default: ({ news, onClose }: { news: NewsArticle; onClose: () => void }) => (
    <div role="dialog" aria-label={news.title}>
      <button type="button" onClick={onClose}>Close</button>
    </div>
  ),
}));

import App from './App';
import { getSettings } from './services/database/repositories/preferencesRepository.js';
import { getFreshCachedArticles } from './services/database/repositories/articlesRepository.js';
import { fetchNewsWithStatus } from './services/newsService';
import { recordArticlesReadAsync } from './services/readingHistory';

describe('App Unread and Read sections', () => {
  beforeEach(() => {
    mockHistory = {
      version: 1,
      records: {
        'read-old': { id: 'read-old', readAt: '2026-11-30T09:00:00Z', dateKey: '2026-11-30' },
        'read-new': { id: 'read-new', readAt: '2026-11-30T11:30:00Z', dateKey: '2026-11-30' },
      },
    };
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Unread section above Read section, both sorted latest-first, and moves read articles to Read section', async () => {
    render(<App />);

    const unreadSection = await screen.findByRole('region', { name: 'অপঠিত সংবাদ' });
    const readSection = await screen.findByRole('region', { name: 'পঠিত সংবাদ' });

    // Unread section must appear before Read section in document order
    expect(
      unreadSection.compareDocumentPosition(readSection) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // Unread section sorted latest-first: নতুন অপঠিত খবর (12:00) before পুরনো অপঠিত খবর (08:00)
    const unreadTitles = within(unreadSection)
      .getAllByRole('heading', { level: 3 })
      .map(el => el.textContent)
      .filter(t => t !== 'অপঠিত সংবাদ');
    expect(unreadTitles).toEqual(['নতুন অপঠিত খবর', 'পুরনো অপঠিত খবর']);

    // Read section sorted latest-first: নতুন পঠিত খবর (11:00) before পুরনো পঠিত খবর (07:00)
    const readTitles = within(readSection)
      .getAllByRole('heading', { level: 3 })
      .map(el => el.textContent)
      .filter(t => t !== 'পঠিত সংবাদ');
    expect(readTitles).toEqual(['নতুন পঠিত খবর', 'পুরনো পঠিত খবর']);

    // Click 'নতুন অপঠিত খবর' (12:00) to read it -> it should move to the top of Read section
    const articleBtn = within(unreadSection).getByRole('button', { name: 'নতুন অপঠিত খবর' });
    fireEvent.click(articleBtn);

    await waitFor(() => {
      const updatedUnreadTitles = within(unreadSection)
        .getAllByRole('heading', { level: 3 })
        .map(el => el.textContent)
        .filter(t => t !== 'অপঠিত সংবাদ');
      expect(updatedUnreadTitles).toEqual(['পুরনো অপঠিত খবর']);

      const updatedReadTitles = within(readSection)
        .getAllByRole('heading', { level: 3 })
        .map(el => el.textContent)
        .filter(t => t !== 'পঠিত সংবাদ');
      expect(updatedReadTitles).toEqual(['নতুন অপঠিত খবর', 'নতুন পঠিত খবর', 'পুরনো পঠিত খবর']);
    });
  });

  it('marks all articles in a clustered card as read and moves the card to the Read section', async () => {
    const clusteredArticles = [
      {
        id: 'metro-pa',
        title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ',
        pubDate: '2026-11-30T12:00:00Z',
        isDateUnknown: false,
        image: '',
        source: 'প্রথম আলো',
        sourceId: 'prothom-alo',
        sourceColor: '#ed1c24',
        category: 'Bangladesh',
        content: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ রয়েছে।',
        link: 'https://example.com/metro-1',
      },
      {
        id: 'metro-bbc',
        title: 'ঢাকার মেট্রোরেলের চলাচল স্থগিত, ভোগান্তিতে যাত্রীরা',
        pubDate: '2026-11-30T11:30:00Z',
        isDateUnknown: false,
        image: '',
        source: 'বিবিসি বাংলা',
        sourceId: 'bbc-bangla',
        sourceColor: '#bb1919',
        category: 'Bangladesh',
        content: 'ঢাকার মেট্রোরেলের চলাচল সাময়িক স্থগিত হওয়ায় যাত্রীরা ভোগান্তিতে।',
        link: 'https://example.com/metro-2',
      },
    ];

    mockHistory = { version: 1, records: {} };
    vi.mocked(getSettings).mockImplementationOnce(async (defaults: AppSettings) => ({
      ...defaults,
      enableClustering: true,
      autoRefresh: false,
    }));
    vi.mocked(getFreshCachedArticles).mockImplementationOnce(async () => clusteredArticles);

    render(<App />);

    const unreadSection = await screen.findByRole('region', { name: 'অপঠিত সংবাদ' });
    const readSection = await screen.findByRole('region', { name: 'পঠিত সংবাদ' });

    const markAllBtn = within(unreadSection).getByRole('button', {
      name: 'সবগুলো পঠিত হিসেবে চিহ্নিত করুন',
    });
    fireEvent.click(markAllBtn);

    await waitFor(() => {
      expect(recordArticlesReadAsync).toHaveBeenCalled();
      expect(within(unreadSection).queryByText('ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ')).toBeNull();
      expect(within(readSection).getByText('ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ')).toBeTruthy();
      expect(within(readSection).getByText('ঢাকার মেট্রোরেলের চলাচল স্থগিত, ভোগান্তিতে যাত্রীরা')).toBeTruthy();
    });
  });

  it('preserves both clusters as read when marking two grouped cards read consecutively before persistence resolves', async () => {
    const twoClusters: NewsArticle[] = [
      {
        id: 'c1-a',
        title: 'ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা',
        pubDate: '2026-11-30T12:00:00Z',
        isDateUnknown: false,
        category: 'Bangladesh',
        source: 'Prothom Alo',
        link: 'https://example.com/c1-a',
        content: '',
      },
      {
        id: 'c1-b',
        title: 'ঢাকার মেট্রোরেল চলাচল সাময়িক বন্ধ, ভোগান্তিতে যাত্রীরা',
        pubDate: '2026-11-30T11:50:00Z',
        isDateUnknown: false,
        category: 'Bangladesh',
        source: 'BBC Bangla',
        link: 'https://example.com/c1-b',
        content: '',
      },
      {
        id: 'c2-a',
        title: 'বাংলাদেশ ক্রিকেট দলের নতুন কোচ নিয়োগ সম্পন্ন',
        pubDate: '2026-11-30T11:00:00Z',
        isDateUnknown: false,
        category: 'Sports',
        source: 'Prothom Alo',
        link: 'https://example.com/c2-a',
        content: '',
      },
      {
        id: 'c2-b',
        title: 'বাংলাদেশ ক্রিকেট দলের নতুন কোচ নিয়োগ চূড়ান্ত',
        pubDate: '2026-11-30T10:50:00Z',
        isDateUnknown: false,
        category: 'Sports',
        source: 'Somoy News',
        link: 'https://example.com/c2-b',
        content: '',
      },
    ];

    mockHistory = { version: 1, records: {} };
    vi.mocked(getSettings).mockImplementationOnce(async (defaults: AppSettings) => ({
      ...defaults,
      enableClustering: true,
      autoRefresh: false,
    }));
    vi.mocked(getFreshCachedArticles).mockImplementationOnce(async () => twoClusters);

    // Defer both SQLite writes so they overlap and resolve out of order
    const resolvers: Array<() => void> = [];
    vi.mocked(recordArticlesReadAsync).mockImplementation(async (history, articles) => {
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      const nextRecords = { ...(history?.records || {}) };
      for (const article of articles) {
        if (article?.id) {
          nextRecords[article.id] = {
            id: article.id,
            readAt: '2026-11-30T12:15:00Z',
            dateKey: '2026-11-30',
            category: article.category || null,
            source: article.source || null,
            sourceId: article.sourceId || null,
          };
        }
      }
      return { version: 1, records: nextRecords };
    });

    render(<App />);

    const unreadSection = await screen.findByRole('region', { name: 'অপঠিত সংবাদ' });
    const readSection = await screen.findByRole('region', { name: 'পঠিত সংবাদ' });

    const markButtons = within(unreadSection).getAllByRole('button', {
      name: 'সবগুলো পঠিত হিসেবে চিহ্নিত করুন',
    });
    expect(markButtons.length).toBe(2);

    // Click both before either DB write resolves
    fireEvent.click(markButtons[0]);
    fireEvent.click(markButtons[1]);

    // Resolve second write before first to simulate out-of-order completion
    expect(resolvers.length).toBe(2);
    resolvers[1]();
    resolvers[0]();

    await waitFor(() => {
      expect(within(unreadSection).queryByText('ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা')).toBeNull();
      expect(within(unreadSection).queryByText('বাংলাদেশ ক্রিকেট দলের নতুন কোচ নিয়োগ সম্পন্ন')).toBeNull();
      expect(within(readSection).getByText('ঢাকায় মেট্রোরেল চলাচল সাময়িক বন্ধ ঘোষণা')).toBeTruthy();
      expect(within(readSection).getByText('বাংলাদেশ ক্রিকেট দলের নতুন কোচ নিয়োগ সম্পন্ন')).toBeTruthy();
    });
  });

  it('never shows cached read articles or disabled-source articles in Unread while initial online sync is still pending', async () => {
    // Keep online sync pending so we inspect the exact initial startup cache render
    vi.mocked(fetchNewsWithStatus).mockImplementationOnce(
      () => new Promise(() => {})
    );

    vi.mocked(getFreshCachedArticles).mockImplementationOnce(async () => [
      ...sampleArticles,
      {
        id: 'cached-flag-read',
        title: 'ক্যাশে পঠিত হিসেবে চিহ্নিত খবর',
        pubDate: '2026-11-30T13:00:00Z',
        isDateUnknown: false,
        image: '',
        source: 'প্রথম আলো',
        sourceId: 'prothom-alo',
        sourceColor: '#ed1c24',
        category: 'Bangladesh',
        content: 'বিবরণ ৫',
        link: 'https://example.com/5',
        isRead: true,
      },
      {
        id: 'disabled-source-item',
        title: 'নিষ্ক্রিয় উৎসের খবর',
        pubDate: '2026-11-30T13:30:00Z',
        isDateUnknown: false,
        image: '',
        source: 'অজানা উৎস',
        sourceId: 'disabled-source',
        sourceColor: '#666',
        category: 'Bangladesh',
        content: 'বিবরণ ৬',
        link: 'https://example.com/6',
      },
    ]);

    render(<App />);

    const unreadSection = await screen.findByRole('region', { name: 'অপঠিত সংবাদ' });
    const readSection = await screen.findByRole('region', { name: 'পঠিত সংবাদ' });

    expect(within(unreadSection).queryByText('নতুন পঠিত খবর')).toBeNull();
    expect(within(unreadSection).queryByText('পুরনো পঠিত খবর')).toBeNull();
    expect(within(unreadSection).queryByText('ক্যাশে পঠিত হিসেবে চিহ্নিত খবর')).toBeNull();
    expect(within(unreadSection).queryByText('নিষ্ক্রিয় উৎসের খবর')).toBeNull();

    expect(within(readSection).getByText('নতুন পঠিত খবর')).toBeTruthy();
    expect(within(readSection).getByText('পুরনো পঠিত খবর')).toBeTruthy();
    expect(within(readSection).getByText('ক্যাশে পঠিত হিসেবে চিহ্নিত খবর')).toBeTruthy();
  });
});
