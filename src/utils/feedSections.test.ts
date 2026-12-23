import { describe, it, expect } from 'vitest';
import { partitionAndSortFeedEntries, compareFeedEntriesByLatest } from './feedSections';

const makeEntry = (id: string, pubDate: string | null, isDateUnknown: boolean = false) => ({
  id,
  primary: {
    id,
    title: `Article ${id}`,
    pubDate,
    isDateUnknown,
  },
  related: [],
  count: 1,
  isCluster: false,
});

describe('feedSections partitioning and sorting', () => {
  it('partitions entries into unread and read and sorts both latest-first', () => {
    const entries = [
      makeEntry('old-unread', '2026-11-30T08:00:00Z'),
      makeEntry('old-read', '2026-11-30T07:00:00Z'),
      makeEntry('new-unread', '2026-11-30T12:00:00Z'),
      makeEntry('new-read', '2026-11-30T11:00:00Z'),
      makeEntry('mid-unread', '2026-11-30T10:00:00Z'),
      makeEntry('mid-read', '2026-11-30T09:00:00Z'),
    ];

    const readIds = new Set(['old-read', 'new-read', 'mid-read']);
    const { unread, read } = partitionAndSortFeedEntries(entries, readIds);

    expect(unread.map(e => e.id)).toEqual(['new-unread', 'mid-unread', 'old-unread']);
    expect(read.map(e => e.id)).toEqual(['new-read', 'mid-read', 'old-read']);
  });

  it('moves an article from unread to read while maintaining latest-first order in both', () => {
    const entries = [
      makeEntry('a1', '2026-11-30T10:00:00Z'),
      makeEntry('a2', '2026-11-30T12:00:00Z'),
      makeEntry('a3', '2026-11-30T09:00:00Z'),
    ];

    const before = partitionAndSortFeedEntries(entries, new Set(['a3']));
    expect(before.unread.map(e => e.id)).toEqual(['a2', 'a1']);
    expect(before.read.map(e => e.id)).toEqual(['a3']);

    // Mark a2 as read
    const after = partitionAndSortFeedEntries(entries, new Set(['a3', 'a2']));
    expect(after.unread.map(e => e.id)).toEqual(['a1']);
    expect(after.read.map(e => e.id)).toEqual(['a2', 'a3']);
  });

  it('places unknown-date articles at the end of both unread and read sections', () => {
    const entries = [
      makeEntry('u-unknown', null, true),
      makeEntry('u-dated', '2026-11-30T10:00:00Z'),
      makeEntry('r-unknown', null, true),
      makeEntry('r-dated', '2026-11-30T08:00:00Z'),
    ];

    const { unread, read } = partitionAndSortFeedEntries(entries, new Set(['r-unknown', 'r-dated']));

    expect(unread.map(e => e.id)).toEqual(['u-dated', 'u-unknown']);
    expect(read.map(e => e.id)).toEqual(['r-dated', 'r-unknown']);
  });

  it('works with plain article objects as well as clustered entries', () => {
    const plain = [
      { id: 'p1', pubDate: '2026-11-30T06:00:00Z' },
      { id: 'p2', pubDate: '2026-11-30T14:00:00Z' },
    ];
    plain.sort(compareFeedEntriesByLatest);
    expect(plain.map(p => p.id)).toEqual(['p2', 'p1']);
  });

  it('moves a clustered card to read once its primary article is read, while keeping unread-primary clusters in unread', () => {
    const clusterEntry = {
      id: 'c1',
      primary: { id: 'c1', title: 'Primary', pubDate: '2026-11-30T12:00:00Z', isDateUnknown: false },
      related: [
        { id: 'c2', title: 'Related 1', pubDate: '2026-11-30T11:30:00Z', isDateUnknown: false },
        { id: 'c3', title: 'Related 2', pubDate: '2026-11-30T11:00:00Z', isDateUnknown: false },
      ],
      count: 3,
      isCluster: true,
    };

    // Only a related article read while primary is unread -> stays in unread
    const relatedOnly = partitionAndSortFeedEntries([clusterEntry], new Set(['c2']));
    expect(relatedOnly.unread.map(e => e.id)).toEqual(['c1']);
    expect(relatedOnly.read).toEqual([]);

    // Primary read -> moves to read section so no "পড়া হয়েছে" card shows in unread
    const primaryRead = partitionAndSortFeedEntries([clusterEntry], new Set(['c1']));
    expect(primaryRead.unread).toEqual([]);
    expect(primaryRead.read.map(e => e.id)).toEqual(['c1']);

    // All articles in cluster read -> stays in read section
    const allRead = partitionAndSortFeedEntries([clusterEntry], new Set(['c1', 'c2', 'c3']));
    expect(allRead.unread).toEqual([]);
    expect(allRead.read.map(e => e.id)).toEqual(['c1']);
  });

  it('treats cached articles with isRead=true as read even if readIds does not yet contain them', () => {
    const cachedRead = {
      id: 'cached-read',
      primary: { id: 'cached-read', title: 'Cached Read', pubDate: '2026-11-30T12:00:00Z', isRead: true },
      related: [],
      count: 1,
      isCluster: false,
    };
    const cachedUnread = makeEntry('cached-unread', '2026-11-30T11:00:00Z');

    const { unread, read } = partitionAndSortFeedEntries([cachedRead, cachedUnread], new Set());
    expect(unread.map(e => e.id)).toEqual(['cached-unread']);
    expect(read.map(e => e.id)).toEqual(['cached-read']);
  });
});
