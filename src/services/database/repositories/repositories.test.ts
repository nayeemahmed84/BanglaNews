import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { configureDatabase, resetDatabaseForTests } from '../index';
import {
  getBookmarks,
  replaceBookmarks,
  toggleBookmark,
} from './bookmarksRepository';
import {
  getFollowedTopics,
  replaceFollowedTopics,
} from './followedTopicsRepository';
import {
  getPreference,
  setPreference,
} from './preferencesRepository';
import {
  getSummaryFromDb,
  saveSummaryToDb,
  clearSummaryCacheInDb,
  countSummaryCacheEntries,
} from './summaryCacheRepository';
import {
  getLearnedBoilerplateHashes,
  recordArticleBlockFingerprints,
  clearLearnedBoilerplateCache,
} from './boilerplateRepository';
import { hashArticleBlock } from '../../../utils/articleCleaner';

describe('SQLite Repositories comprehensive suite', () => {
  beforeEach(async () => {
    await resetDatabaseForTests();
    configureDatabase({ forceBackend: 'sqljs' });
  });

  afterEach(async () => {
    await resetDatabaseForTests();
  });

  it('bookmarksRepository saves, toggles, and deduplicates bookmark IDs', async () => {
    expect(await getBookmarks()).toEqual([]);
    await replaceBookmarks(['a1', 'a2', 'a1']);
    expect(await getBookmarks()).toEqual(['a1', 'a2']);
    const toggled = await toggleBookmark('a1');
    expect(toggled.bookmarked).toBe(false);
    expect(await getBookmarks()).toEqual(['a2']);
  });

  it('followedTopicsRepository persists and replaces topics', async () => {
    expect(await getFollowedTopics()).toEqual([]);
    await replaceFollowedTopics(['ক্রিকেট', 'প্রযুক্তি']);
    expect(await getFollowedTopics()).toEqual(['ক্রিকেট', 'প্রযুক্তি']);
    await replaceFollowedTopics(['অর্থনীতি']);
    expect(await getFollowedTopics()).toEqual(['অর্থনীতি']);
  });

  it('preferencesRepository stores and retrieves typed JSON preferences', async () => {
    expect(await getPreference('custom_pref', 'fallback')).toBe('fallback');
    await setPreference('custom_pref', { enabled: true, count: 3 });
    expect(await getPreference('custom_pref')).toEqual({ enabled: true, count: 3 });
  });

  it('summaryCacheRepository caches, retrieves, counts, and clears summaries', async () => {
    await saveSummaryToDb({
      cacheKey: 'art-1::hash-abc',
      articleId: 'art-1',
      contentHash: 'hash-abc',
      summary: 'সংক্ষিপ্ত সারসংক্ষেপ',
    });
    expect(await countSummaryCacheEntries()).toBe(1);
    expect(await getSummaryFromDb('art-1::hash-abc')).toBe('সংক্ষিপ্ত সারসংক্ষেপ');
    expect(await getSummaryFromDb('art-1::different-hash')).toBeNull();

    await clearSummaryCacheInDb();
    expect(await getSummaryFromDb('art-1::hash-abc')).toBeNull();
    expect(await countSummaryCacheEntries()).toBe(0);
  });

  it('boilerplateRepository learns repeated block fingerprints across distinct articles', async () => {
    clearLearnedBoilerplateCache();
    const blockText = 'সর্বস্বত্ব সংরক্ষিত © ২০২৬ উদাহরণ সংবাদপত্র লিমিটেড';
    await recordArticleBlockFingerprints('example.com', 'https://example.com/1', [blockText]);
    await recordArticleBlockFingerprints('example.com', 'https://example.com/2', [blockText]);
    await recordArticleBlockFingerprints('example.com', 'https://example.com/3', [blockText]);

    const learned = await getLearnedBoilerplateHashes('example.com');
    expect(learned.has(hashArticleBlock(blockText))).toBe(true);
  });
});
