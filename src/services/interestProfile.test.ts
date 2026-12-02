import { describe, it, expect } from 'vitest';
import {
  createEmptyInterestProfile,
  computeEngagementScore,
  applyEngagementToProfile,
  applyQuickSkipToProfile,
  scoreArticleInterest,
  decayFeatureScore,
  extractInterestKeywords,
} from './interestProfile';

describe('interestProfile adaptive engine', () => {
  it('computes high score for deep focused reads and negative score for quick bounces', () => {
    const deepRead = computeEngagementScore({
      article: { title: 'বাংলাদেশ ক্রিকেট দলের জয়', category: 'Sports' },
      activeReadMs: 55_000,
      totalOpenMs: 58_000,
      expectedReadMs: 60_000,
      maxScrollDepth: 0.95,
      blurCount: 0,
    });

    const distractedSkim = computeEngagementScore({
      article: { title: 'বাংলাদেশ ক্রিকেট দলের জয়', category: 'Sports' },
      activeReadMs: 12_000,
      totalOpenMs: 60_000,
      expectedReadMs: 60_000,
      maxScrollDepth: 0.3,
      blurCount: 4,
    });

    const quickBounce = computeEngagementScore({
      article: { title: 'বাংলাদেশ ক্রিকেট দলের জয়', category: 'Sports' },
      activeReadMs: 1_800,
      totalOpenMs: 2_000,
      expectedReadMs: 60_000,
      maxScrollDepth: 0.1,
      blurCount: 0,
    });

    expect(deepRead).toBeGreaterThan(0.8);
    expect(distractedSkim).toBeLessThan(deepRead);
    expect(quickBounce).toBeLessThan(0);
  });

  it('extracts Bengali and English keywords while excluding stopwords', () => {
    const keywords = extractInterestKeywords({
      title: 'বাংলাদেশ ক্রিকেট বিশ্বকাপ সেমিফাইনালে জয়ী এবং নতুন রেকর্ড',
      summary: 'AI technology breakthrough in Dhaka',
    });

    expect(keywords).toContain('ক্রিকেট');
    expect(keywords).toContain('বিশ্বকাপ');
    expect(keywords).toContain('technology');
    expect(keywords).not.toContain('এবং');
    expect(keywords).not.toContain('নতুন');
  });

  it('ranks unread articles according to learned reading behavior', () => {
    const now = Date.now();
    let profile = createEmptyInterestProfile(now);

    // User reads 3 tech/AI articles deeply
    for (let i = 0; i < 3; i++) {
      profile = applyEngagementToProfile(profile, {
        article: {
          title: 'কৃত্রিম বুদ্ধিমত্তা ও প্রযুক্তি খাতে নতুন উদ্ভাবন',
          category: 'Technology',
          sourceId: 'prothomalo',
        },
        activeReadMs: 50_000,
        totalOpenMs: 52_000,
        expectedReadMs: 50_000,
        maxScrollDepth: 0.95,
        timestamp: now - (3 - i) * 60_000,
      });
    }

    const techArticle = {
      id: 'tech-1',
      title: 'প্রযুক্তি ও কৃত্রিম বুদ্ধিমত্তার ভবিষ্যৎ',
      category: 'Technology',
      sourceId: 'prothomalo',
      pubDate: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    };

    const politicsArticle = {
      id: 'pol-1',
      title: 'সংসদ অধিবেশনে নতুন বিল উত্থাপন',
      category: 'Politics',
      sourceId: 'somoynews',
      pubDate: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    };

    const techScore = scoreArticleInterest(techArticle, profile, { now });
    const polScore = scoreArticleInterest(politicsArticle, profile, { now });

    expect(techScore).toBeGreaterThan(polScore);
  });

  it('dynamically adapts when user interests shift over time via exponential decay', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const thirtyDaysAgo = Date.now() - 30 * dayMs;
    const now = Date.now();

    // 30 days ago user loved Sports
    let profile = createEmptyInterestProfile(thirtyDaysAgo);
    for (let i = 0; i < 4; i++) {
      profile = applyEngagementToProfile(profile, {
        article: {
          title: 'ক্রিকেট বিশ্বকাপ ম্যাচ বিশ্লেষণ',
          category: 'Sports',
          sourceId: 'prothomalo',
        },
        activeReadMs: 60_000,
        totalOpenMs: 60_000,
        expectedReadMs: 60_000,
        maxScrollDepth: 1,
        timestamp: thirtyDaysAgo,
      });
    }

    // Verify old interest decayed significantly after 30 days
    const decayedSports = decayFeatureScore(profile.keywords['ক্রিকেট'], 7 * dayMs, now);
    expect(decayedSports).toBeLessThan(profile.keywords['ক্রিকেট'].score * 0.1);

    // Today user shifts interest to Economy
    for (let i = 0; i < 2; i++) {
      profile = applyEngagementToProfile(profile, {
        article: {
          title: 'শেয়ারবাজার ও অর্থনীতিতে নতুন প্রবৃদ্ধি',
          category: 'Economy',
          sourceId: 'thedailystar',
        },
        activeReadMs: 55_000,
        totalOpenMs: 56_000,
        expectedReadMs: 55_000,
        maxScrollDepth: 0.95,
        timestamp: now,
      });
    }

    const sportsScore = scoreArticleInterest(
      { title: 'ক্রিকেট ম্যাচের ফলাফল', category: 'Sports', pubDate: new Date(now - 3600_000).toISOString() },
      profile,
      { now }
    );
    const economyScore = scoreArticleInterest(
      { title: 'অর্থনীতি ও শেয়ারবাজার আপডেট', category: 'Economy', pubDate: new Date(now - 3600_000).toISOString() },
      profile,
      { now }
    );

    expect(economyScore).toBeGreaterThan(sportsScore);
  });

  it('reduces interest score when user repeatedly quick-skips a category via Mark as Read', () => {
    const now = Date.now();
    let profile = createEmptyInterestProfile(now);

    for (let i = 0; i < 3; i++) {
      profile = applyQuickSkipToProfile(
        profile,
        [{ title: 'বিনোদন জগতের নতুন সিনেমা মুক্তি', category: 'Entertainment' }],
        now
      );
    }

    const entertainmentScore = scoreArticleInterest(
      { title: 'সিনেমা ও বিনোদন সংবাদ', category: 'Entertainment', pubDate: new Date(now - 3600_000).toISOString() },
      profile,
      { now }
    );
    const neutralScore = scoreArticleInterest(
      { title: 'বিজ্ঞান গবেষণার নতুন সাফল্য', category: 'Science', pubDate: new Date(now - 3600_000).toISOString() },
      profile,
      { now }
    );

    expect(entertainmentScore).toBeLessThan(neutralScore);
  });
});
