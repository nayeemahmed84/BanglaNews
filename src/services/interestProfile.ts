import { normalizeCategoryId } from '../utils/categories';
import { getValidTimestamp } from '../utils/dateUtils';
import { normalizeBanglaText, stripHtmlTags } from '../utils/articleCleaner';
import {
  buildArticleEmbeddingText,
  computeBuiltinSemanticVector,
  getCachedArticleVector,
  matchSemanticTopic,
  scoreAgainstTasteVectors,
  updateInterestCentroidVector,
  updateInterestTasteVectors,
} from './localAi/embeddingEngine';
import {
  getPreference,
  setPreference,
  PREFERENCE_KEYS,
} from './database/repositories/preferencesRepository';
import type { NewsArticle } from '../types';

export type UnreadSortMode = 'interest' | 'latest';

export interface InterestFeatureWeight {
  score: number;
  updatedAt: number;
  interactions: number;
}

export interface UserInterestProfile {
  version: number;
  updatedAt: number;
  totalSignals: number;
  categories: Record<string, InterestFeatureWeight>;
  sources: Record<string, InterestFeatureWeight>;
  keywords: Record<string, InterestFeatureWeight>;
  /** L2-normalized semantic centroid vector learned from engaged articles (Pillar 1). */
  interestVector?: number[];
  /** Multi-centroid reading taste vectors (up to 5 distinct topic clusters). */
  interestVectors?: number[][];
}

export interface ArticleEngagementSignal {
  article: Partial<NewsArticle>;
  /** Focused, active reading time in milliseconds (excludes tab hidden / window blur / idle). */
  activeReadMs: number;
  /** Total wall-clock time the article modal remained open in milliseconds. */
  totalOpenMs: number;
  /** Expected reading time in milliseconds based on article length. */
  expectedReadMs: number;
  /** Maximum scroll progress reached (0.0 to 1.0). */
  maxScrollDepth: number;
  /** Number of times the user lost focus / switched away while reading. */
  blurCount?: number;
  /** Explicit positive signals. */
  bookmarked?: boolean;
  savedOffline?: boolean;
  /** Timestamp of the interaction (defaults to Date.now()). */
  timestamp?: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const KEYWORD_HALF_LIFE_MS = 7 * MS_PER_DAY;
const CATEGORY_HALF_LIFE_MS = 14 * MS_PER_DAY;
const SOURCE_HALF_LIFE_MS = 14 * MS_PER_DAY;
const MAX_STORED_KEYWORDS = 160;
const MIN_SCORE = -3.0;
const MAX_SCORE = 5.0;

// Common Bengali & English stopwords to exclude from topic affinity extraction
const INTEREST_STOP_WORDS = new Set([
  // Bengali
  'ও', 'এবং', 'কিন্তু', 'অথবা', 'তবে', 'জন্য', 'কারণে', 'দ্বারা', 'থেকে', 'চেয়ে', 'চেয়ে',
  'পর', 'উপরে', 'নিচে', 'মধ্যে', 'কাছে', 'দিকে', 'কি', 'কী', 'কেন', 'কিভাবে', 'কীভাবে', 'কবে',
  'কোথায়', 'কোথায়', 'কোন', 'কোনো', 'কে', 'কার', 'কাকে', 'যে', 'যা', 'যিনি', 'যারা', 'যার',
  'হলো', 'হল', 'হচ্ছে', 'হবে', 'হতে', 'হয়ে', 'হয়ে', 'আছে', 'নেই', 'ছিল', 'থাকবে', 'নয়', 'নয়',
  'না', 'নি', 'এই', 'ওই', 'সেই', 'সব', 'সকল', 'কিছু', 'অনেক', 'এক', 'দুই', 'তিন',
  'করা', 'করে', 'করেন', 'করছে', 'করছেন', 'শুরু', 'শেষ', 'বলা', 'বলে', 'বলেন',
  'নিয়ে', 'নিয়ে', 'দিয়ে', 'দিয়ে', 'গেছে', 'গেল', 'যাবে', 'যায়', 'আসা', 'আসে', 'আসেন', 'দেওয়া', 'দেওয়া',
  'দেয়', 'দিতে', 'নেওয়া', 'নেয়', 'নিতে', 'আজ', 'কাল', 'গতকাল', 'আগামীকাল',
  'এখন', 'তখন', 'যখন', 'গুলি', 'গুলো', 'টি', 'টা', 'খানা', 'খানি', 'জন',
  'করেছে', 'করলেন', 'রয়েছে', 'রয়েছে', 'রইল', 'এর', 'তে', 'বিষয়', 'বিষয়',
  'সাথে', 'সঙ্গে', 'উপর', 'নিচ', 'পাশ', 'সামনে', 'পিছনে', 'মত', 'মতো',
  'ভিডিও', 'ছবি', 'লাইভ', 'খবর', 'সংবাদ', 'আপডেট', 'নতুন', 'বছর', 'দিন', 'মাস', 'সময়', 'সময়',
  'বিস্তারিত', 'পড়ুন', 'পড়ুন', 'দেখুন', 'জানালেন', 'জানানো', 'হয়েছে', 'হয়েছে', 'পারে', 'পারেন',
  // English
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'been',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'their', 'they', 'them',
  'will', 'would', 'could', 'should', 'can', 'may', 'might', 'about', 'after', 'before',
  'over', 'under', 'into', 'out', 'new', 'news', 'says', 'said', 'report', 'update', 'live',
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function createEmptyInterestProfile(now: number = Date.now()): UserInterestProfile {
  return {
    version: 1,
    updatedAt: now,
    totalSignals: 0,
    categories: {},
    sources: {},
    keywords: {},
  };
}

/**
 * Exponentially decays a stored feature score based on elapsed time since last update.
 * Ensures changing user interests naturally override older reading habits.
 */
export function decayFeatureScore(
  weight: InterestFeatureWeight | undefined,
  halfLifeMs: number,
  now: number = Date.now()
): number {
  if (!weight || !Number.isFinite(weight.score)) return 0;
  const elapsed = Math.max(0, now - (weight.updatedAt || now));
  if (elapsed === 0) return weight.score;
  const decayFactor = Math.pow(0.5, elapsed / halfLifeMs);
  return weight.score * decayFactor;
}

const BANGLA_SUFFIXES = [
  'গুলোর', 'গুলির', 'গুলোকে', 'গুলিকে', 'গুলোতে', 'গুলিতে',
  'গুলো', 'গুলি', 'দেরকে', 'দের', 'টার', 'টির', 'টাকে', 'টিকে',
  'টাতে', 'টিতে', 'য়ের', 'য়ে', 'ের', 'এর', 'কে', 'তে', 'রা', 'টা', 'টি',
];

/**
 * Light Bangla & English inflection stemmer + NFC normalizer so inflected forms
 * (e.g. "ক্রিকেটের", "ক্রিকেটে", "ক্রিকেট" or "শেয়ারবাজার" / "শেয়ারবাজার")
 * map to the same interest keyword.
 */
export function stemInterestToken(rawWord: string): string {
  const word = normalizeBanglaText(rawWord).toLowerCase();
  if (!word) return '';

  // Bangla inflectional suffix stripping (only when stem stays >= 3 code units)
  if (/[\u0980-\u09FF]/.test(word)) {
    for (const suffix of BANGLA_SUFFIXES) {
      if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
        return word.slice(0, -suffix.length);
      }
    }
    // Single-char locative/genitive suffixes: ে (ক্রিকেটে -> ক্রিকেট), য় (ঢাকায় -> ঢাকা), র (ঢাকার -> ঢাকা)
    if (word.endsWith('ে') && word.length >= 4) {
      return word.slice(0, -1);
    }
    if ((word.endsWith('র') || word.endsWith('য়')) && word.length >= 5) {
      return word.slice(0, -1);
    }
    return word;
  }

  // Light English plural stripping (e.g. "elections" -> "election", "markets" -> "market")
  if (word.length >= 5 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) {
    if (word.endsWith('ies') && word.length >= 6) {
      return word.slice(0, -3) + 'y';
    }
    return word.slice(0, -1);
  }

  return word;
}

/**
 * Extracts normalized, lightly-stemmed Bengali and English topic tokens from an article's
 * title and summary (falling back to shortContent / leading content snippet when summary is absent).
 */
export function extractInterestKeywords(article: Partial<NewsArticle> | null | undefined): string[] {
  if (!article) return [];
  const snippet = article.summary
    || article.shortContent
    || (article.content ? stripHtmlTags(article.content).slice(0, 220) : '');
  const rawText = normalizeBanglaText(`${article.title || ''} ${snippet}`);
  if (!rawText) return [];

  const cleaned = rawText
    .toLowerCase()
    .replace(/[।.,\-_|!?"'`‘’“”:;()[\]{}/\\@#%^&*+=<>~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];

  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const rawWord of cleaned.split(' ')) {
    const trimmed = rawWord.trim();
    if (trimmed.length < 3) continue;
    if (/^[০-৯0-9]+$/.test(trimmed)) continue;
    if (INTEREST_STOP_WORDS.has(trimmed)) continue;

    const stemmed = stemInterestToken(trimmed);
    if (stemmed.length < 3) continue;
    if (INTEREST_STOP_WORDS.has(stemmed)) continue;
    if (seen.has(stemmed)) continue;

    seen.add(stemmed);
    tokens.push(stemmed);
    if (tokens.length >= 12) break;
  }

  return tokens;
}

/**
 * Computes a normalized engagement score in [-0.4, +1.0] from reading behavior:
 * - Active focused reading time vs expected article reading time
 * - Scroll depth reached
 * - Focus ratio (active time / total open time, accounting for tab switches/blurs)
 * - Explicit signals (bookmark, offline save) and quick bounces
 */
export function computeEngagementScore(signal: ArticleEngagementSignal): number {
  const activeReadMs = Math.max(0, Number(signal.activeReadMs) || 0);
  const totalOpenMs = Math.max(activeReadMs, Number(signal.totalOpenMs) || 0);
  const expectedReadMs = clamp(Number(signal.expectedReadMs) || 45_000, 15_000, 180_000);
  const maxScrollDepth = clamp(Number(signal.maxScrollDepth) || 0, 0, 1);
  const blurCount = Math.max(0, Number(signal.blurCount) || 0);
  const bookmarked = Boolean(signal.bookmarked);
  const savedOffline = Boolean(signal.savedOffline);

  // Quick bounce: user opened and closed almost immediately without reading
  if (activeReadMs < 3_500 && maxScrollDepth < 0.25 && !bookmarked && !savedOffline) {
    return -0.35;
  }

  const timeCompletion = clamp(activeReadMs / expectedReadMs, 0, 1.25);
  const timeScore = Math.min(1, timeCompletion);

  const rawFocusRatio = totalOpenMs > 0 ? clamp(activeReadMs / totalOpenMs, 0, 1) : 1;
  // Mild penalty for repeated distraction / window switching
  const focusScore = clamp(rawFocusRatio - Math.min(0.25, blurCount * 0.05), 0, 1);

  // Weighted behavioral engagement
  const behavioral = 0.45 * timeScore + 0.35 * maxScrollDepth + 0.20 * focusScore;

  // Center around a shallow-skim baseline (0.18) so deep reads approach +1.0
  // while very brief/shallow glances stay near 0 or slightly negative.
  let score = (behavioral - 0.18) / 0.82;

  if (bookmarked) score += 0.40;
  if (savedOffline) score += 0.25;

  return clamp(score, -0.4, 1.0);
}

function updateFeatureWeight(
  map: Record<string, InterestFeatureWeight>,
  key: string,
  delta: number,
  halfLifeMs: number,
  now: number
): void {
  if (!key) return;
  const existing = map[key];
  const decayed = decayFeatureScore(existing, halfLifeMs, now);
  // Recency-weighted update (0.88 retention + new delta) ensures rapid adaptation when interests shift
  const nextScore = clamp(decayed * 0.88 + delta, MIN_SCORE, MAX_SCORE);
  map[key] = {
    score: Number(nextScore.toFixed(4)),
    updatedAt: now,
    interactions: (existing?.interactions || 0) + 1,
  };
}

function pruneKeywords(
  keywords: Record<string, InterestFeatureWeight>,
  now: number
): Record<string, InterestFeatureWeight> {
  const entries = Object.entries(keywords);
  if (entries.length <= MAX_STORED_KEYWORDS) return keywords;

  const ranked = entries
    .map(([key, weight]) => ({
      key,
      weight,
      magnitude: Math.abs(decayFeatureScore(weight, KEYWORD_HALF_LIFE_MS, now)),
    }))
    .filter((item) => item.magnitude > 0.03)
    .sort((a, b) => b.magnitude - a.magnitude)
    .slice(0, MAX_STORED_KEYWORDS);

  const pruned: Record<string, InterestFeatureWeight> = {};
  for (const item of ranked) {
    pruned[item.key] = item.weight;
  }
  return pruned;
}

/**
 * Updates the user's dynamic interest profile with a completed article reading session.
 * Returns a new profile object (immutable update).
 */
export function applyEngagementToProfile(
  profile: UserInterestProfile | null | undefined,
  signal: ArticleEngagementSignal
): UserInterestProfile {
  const now = signal.timestamp ?? Date.now();
  const base = profile ?? createEmptyInterestProfile(now);
  const engagement = computeEngagementScore(signal);

  const next: UserInterestProfile = {
    version: 1,
    updatedAt: now,
    totalSignals: (base.totalSignals || 0) + 1,
    categories: { ...base.categories },
    sources: { ...base.sources },
    keywords: { ...base.keywords },
    interestVector: base.interestVector ? [...base.interestVector] : undefined,
    interestVectors: base.interestVectors ? base.interestVectors.map((v) => [...v]) : undefined,
  };

  const articleText = buildArticleEmbeddingText(signal.article);
  if (articleText.length >= 6) {
    const articleVec = computeBuiltinSemanticVector(articleText);
    next.interestVector = updateInterestCentroidVector(next.interestVector, articleVec, engagement * 0.65);
    next.interestVectors = updateInterestTasteVectors(next.interestVectors, articleVec, engagement * 0.65);
  }

  const categoryKey = signal.article.category ? normalizeCategoryId(signal.article.category) : '';
  if (categoryKey && categoryKey !== 'All') {
    updateFeatureWeight(next.categories, categoryKey, engagement * 1.0, CATEGORY_HALF_LIFE_MS, now);
  }

  const sourceKey = (signal.article.sourceId || signal.article.source || '').trim().toLowerCase();
  if (sourceKey) {
    updateFeatureWeight(next.sources, sourceKey, engagement * 0.75, SOURCE_HALF_LIFE_MS, now);
  }

  const keywords = extractInterestKeywords(signal.article);
  if (keywords.length > 0) {
    const perKeywordDelta = engagement * 0.85;
    for (const kw of keywords) {
      updateFeatureWeight(next.keywords, kw, perKeywordDelta, KEYWORD_HALF_LIFE_MS, now);
    }
    next.keywords = pruneKeywords(next.keywords, now);
  }

  return next;
}

/**
 * Applies a mild negative signal when a user explicitly clicks "Mark as Read" on an unread card
 * without opening/reading it (indicating they want to skip this topic).
 */
export function applyQuickSkipToProfile(
  profile: UserInterestProfile | null | undefined,
  articles: Partial<NewsArticle>[],
  now: number = Date.now()
): UserInterestProfile {
  const valid = articles.filter((a) => a && (a.title || a.category || a.source));
  if (valid.length === 0) return profile ?? createEmptyInterestProfile(now);

  const base = profile ?? createEmptyInterestProfile(now);
  const next: UserInterestProfile = {
    version: 1,
    updatedAt: now,
    totalSignals: (base.totalSignals || 0) + 1,
    categories: { ...base.categories },
    sources: { ...base.sources },
    keywords: { ...base.keywords },
    interestVector: base.interestVector ? [...base.interestVector] : undefined,
    interestVectors: base.interestVectors ? base.interestVectors.map((v) => [...v]) : undefined,
  };

  const skipDelta = -0.22;
  const primary = valid[0];
  const skipText = buildArticleEmbeddingText(primary);
  if (skipText.length >= 6 && (next.interestVector?.length || next.interestVectors?.length)) {
    const skipVec = computeBuiltinSemanticVector(skipText);
    if (next.interestVector?.length) {
      next.interestVector = updateInterestCentroidVector(next.interestVector, skipVec, skipDelta * 0.4, 0.98);
    }
    if (next.interestVectors?.length) {
      next.interestVectors = updateInterestTasteVectors(next.interestVectors, skipVec, skipDelta * 0.4);
    }
  }
  const categoryKey = primary.category ? normalizeCategoryId(primary.category) : '';
  if (categoryKey && categoryKey !== 'All') {
    updateFeatureWeight(next.categories, categoryKey, skipDelta * 0.8, CATEGORY_HALF_LIFE_MS, now);
  }

  const seenKeywords = new Set<string>();
  for (const article of valid.slice(0, 3)) {
    for (const kw of extractInterestKeywords(article)) {
      if (seenKeywords.has(kw)) continue;
      seenKeywords.add(kw);
      updateFeatureWeight(next.keywords, kw, skipDelta, KEYWORD_HALF_LIFE_MS, now);
    }
  }
  next.keywords = pruneKeywords(next.keywords, now);

  return next;
}

/**
 * Applies an explicit positive interest signal when a user bookmarks a card directly from the feed.
 */
export function applyBookmarkToProfile(
  profile: UserInterestProfile | null | undefined,
  article: Partial<NewsArticle> | null | undefined,
  now: number = Date.now()
): UserInterestProfile {
  if (!article || (!article.title && !article.category && !article.source)) {
    return profile ?? createEmptyInterestProfile(now);
  }

  const base = profile ?? createEmptyInterestProfile(now);
  const next: UserInterestProfile = {
    version: 1,
    updatedAt: now,
    totalSignals: (base.totalSignals || 0) + 1,
    categories: { ...base.categories },
    sources: { ...base.sources },
    keywords: { ...base.keywords },
    interestVector: base.interestVector ? [...base.interestVector] : undefined,
    interestVectors: base.interestVectors ? base.interestVectors.map((v) => [...v]) : undefined,
  };

  const bookmarkDelta = 0.55;
  const bookmarkText = buildArticleEmbeddingText(article);
  if (bookmarkText.length >= 6) {
    const bookmarkVec = computeBuiltinSemanticVector(bookmarkText);
    next.interestVector = updateInterestCentroidVector(next.interestVector, bookmarkVec, bookmarkDelta * 0.7);
    next.interestVectors = updateInterestTasteVectors(next.interestVectors, bookmarkVec, bookmarkDelta * 0.7);
  }
  const categoryKey = article.category ? normalizeCategoryId(article.category) : '';
  if (categoryKey && categoryKey !== 'All') {
    updateFeatureWeight(next.categories, categoryKey, bookmarkDelta * 1.0, CATEGORY_HALF_LIFE_MS, now);
  }

  const sourceKey = (article.sourceId || article.source || '').trim().toLowerCase();
  if (sourceKey) {
    updateFeatureWeight(next.sources, sourceKey, bookmarkDelta * 0.7, SOURCE_HALF_LIFE_MS, now);
  }

  const keywords = extractInterestKeywords(article);
  if (keywords.length > 0) {
    for (const kw of keywords) {
      updateFeatureWeight(next.keywords, kw, bookmarkDelta * 0.9, KEYWORD_HALF_LIFE_MS, now);
    }
    next.keywords = pruneKeywords(next.keywords, now);
  }

  return next;
}

/**
 * Scores a single unread article for the user by combining:
 * 1. Dynamic time-decayed interest affinity (category + multi-keyword coverage + source + followed topics)
 * 2. Freshness decay + breaking-news boost (so very fresh stories stay competitive)
 */
export function scoreArticleInterest(
  article: Partial<NewsArticle> | null | undefined,
  profile: UserInterestProfile | null | undefined,
  options: { now?: number; followedTopics?: string[] } = {}
): number {
  if (!article) return -Infinity;
  const now = options.now ?? Date.now();

  // Freshness score in [0, 1] (half-weight at 12 hours old)
  const pubTs = getValidTimestamp(article);
  const ageHours = pubTs !== null ? Math.max(0, (now - pubTs) / (60 * 60 * 1000)) : 72;
  const freshness = 1 / (1 + ageHours / 12);

  // Subtle breaking-news boost for very fresh articles (< 2 hours old)
  const breakingBoost = ageHours < 2 ? (1 - ageHours / 2) * 0.14 : 0;

  // Resolve article semantic vector once (uses cached neural vector when available and dim-compatible)
  const articleId = article.id ? String(article.id) : '';
  const builtinText = buildArticleEmbeddingText(article);
  const articleBuiltinVec = builtinText.length >= 6 ? computeBuiltinSemanticVector(builtinText) : null;
  const cachedNeuralVec = articleId ? getCachedArticleVector(articleId) : null;

  // Followed topics explicit + cross-lingual semantic boost (e.g., "ক্রিকেট" matches BCB/ODI/Tigers)
  let followedBoost = 0;
  if (options.followedTopics && options.followedTopics.length > 0) {
    const haystack = normalizeBanglaText(
      `${article.title || ''} ${article.summary || article.shortContent || ''}`
    ).toLowerCase();
    let topicHits = 0;
    for (const topic of options.followedTopics) {
      const normTopic = normalizeBanglaText(topic).toLowerCase();
      if (!normTopic) continue;
      if (haystack.includes(normTopic)) {
        topicHits++;
      } else if (articleBuiltinVec && matchSemanticTopic(normTopic, articleBuiltinVec, 0.34).matched) {
        topicHits += 0.8;
      }
    }
    if (topicHits > 0) {
      followedBoost = Math.min(0.40, 0.28 + Math.max(0, topicHits - 1) * 0.06);
    }
  }

  if (!profile || profile.totalSignals === 0) {
    return freshness + breakingBoost + followedBoost;
  }

  // 1. Category affinity in [-1, 1]
  const categoryKey = article.category ? normalizeCategoryId(article.category) : '';
  const catRaw = categoryKey ? decayFeatureScore(profile.categories[categoryKey], CATEGORY_HALF_LIFE_MS, now) : 0;
  const catAffinity = Math.tanh(catRaw / 2.0);

  // 2. Source affinity in [-1, 1]
  const sourceKey = (article.sourceId || article.source || '').trim().toLowerCase();
  const srcRaw = sourceKey ? decayFeatureScore(profile.sources[sourceKey], SOURCE_HALF_LIFE_MS, now) : 0;
  const srcAffinity = Math.tanh(srcRaw / 2.0);

  // 3. Keyword / topic affinity in [-1, 1] (top 3 matching keywords, weighted by match coverage)
  const keywords = extractInterestKeywords(article);
  let kwAffinity = 0;
  if (keywords.length > 0) {
    const matchedScores = keywords
      .map((kw) => decayFeatureScore(profile.keywords[kw], KEYWORD_HALF_LIFE_MS, now))
      .filter((s) => Math.abs(s) > 0.02)
      .sort((a, b) => Math.abs(b) - Math.abs(a))
      .slice(0, 3);

    if (matchedScores.length > 0) {
      const avg = matchedScores.reduce((sum, val) => sum + val, 0) / matchedScores.length;
      const coverageFactor = 0.65 + 0.35 * (matchedScores.length / 3);
      kwAffinity = Math.tanh(avg / 1.5) * coverageFactor;
    }
  }

  // 4. Multi-centroid semantic vector affinity in [-1, 1] (bridges synonyms & Bangla<->English concepts)
  let semanticAffinity = 0;
  const hasTasteVecs = Boolean(
    (profile.interestVectors && profile.interestVectors.length > 0) ||
      (Array.isArray(profile.interestVector) && profile.interestVector.length > 0)
  );
  if (hasTasteVecs) {
    const candidateVec = cachedNeuralVec && cachedNeuralVec.length === 256
      ? cachedNeuralVec
      : articleBuiltinVec;
    if (candidateVec && candidateVec.length > 0) {
      const sim = scoreAgainstTasteVectors(candidateVec, profile.interestVectors, profile.interestVector);
      semanticAffinity = Math.tanh(sim * 2.2);
    }
  }

  const affinity = hasTasteVecs
    ? 0.28 * catAffinity + 0.34 * kwAffinity + 0.16 * srcAffinity + 0.22 * semanticAffinity + followedBoost
    : 0.36 * catAffinity + 0.44 * kwAffinity + 0.20 * srcAffinity + followedBoost;

  // Gradually ramp personalization strength as the user accumulates reading signals (1 -> 5+)
  const confidence = Math.min(1, profile.totalSignals / 5);
  const affinityWeight = 0.30 + 0.40 * confidence; // 0.30 -> 0.70
  const freshnessWeight = 1 - affinityWeight;       // 0.70 -> 0.30

  return affinityWeight * affinity + freshnessWeight * freshness + breakingBoost;
}

/**
 * Scores a feed entry (either a single article or a cluster of related articles).
 * Clusters receive the best score across their articles plus a multi-source coverage boost
 * (stronger when the multi-outlet story is fresh breaking news).
 */
export function scoreFeedEntryInterest(
  articles: Partial<NewsArticle>[],
  profile: UserInterestProfile | null | undefined,
  options: { now?: number; followedTopics?: string[] } = {}
): number {
  if (!articles || articles.length === 0) return -Infinity;
  const now = options.now ?? Date.now();
  let best = -Infinity;
  let newestAgeHours = Infinity;

  for (const article of articles) {
    const s = scoreArticleInterest(article, profile, options);
    if (s > best) best = s;
    const ts = getValidTimestamp(article);
    if (ts !== null) {
      const age = Math.max(0, (now - ts) / (60 * 60 * 1000));
      if (age < newestAgeHours) newestAgeHours = age;
    }
  }

  // Multi-outlet stories get a coverage boost (extra weight if breaking within last 4h)
  let clusterBoost = 0;
  if (articles.length > 1) {
    const baseCluster = Math.min(0.14, (articles.length - 1) * 0.045);
    const breakingMultiplier = newestAgeHours < 4 ? 1.5 : 1.0;
    clusterBoost = baseCluster * breakingMultiplier;
  }

  return best + clusterBoost;
}

/**
 * Diversity-aware reranker (MMR-lite) for unread feed entries:
 * Preserves top-interest ranking while gently penalizing monotonous consecutive
 * streaks of the same category or source so the feed stays balanced and engaging.
 */
export function rankFeedEntriesByInterest<T>(
  entries: T[],
  getScore: (entry: T) => number,
  getPrimaryArticle: (entry: T) => Partial<NewsArticle> | null | undefined,
  fallbackCompare: (a: T, b: T) => number
): T[] {
  if (entries.length <= 2) {
    return [...entries].sort((a, b) => {
      const diff = getScore(b) - getScore(a);
      return Math.abs(diff) > 1e-6 ? diff : fallbackCompare(a, b);
    });
  }

  // Initial sort by pure interest score descending
  const pool = entries
    .map((entry) => {
      const primary = getPrimaryArticle(entry);
      return {
        entry,
        baseScore: getScore(entry),
        category: primary?.category ? normalizeCategoryId(primary.category) : '',
        source: (primary?.sourceId || primary?.source || '').trim().toLowerCase(),
      };
    })
    .sort((a, b) => {
      const diff = b.baseScore - a.baseScore;
      return Math.abs(diff) > 1e-6 ? diff : fallbackCompare(a.entry, b.entry);
    });

  const result: T[] = [];
  const recentCategories: string[] = [];
  const recentSources: string[] = [];
  const WINDOW = 18;

  while (pool.length > 0) {
    const lookahead = Math.min(pool.length, WINDOW);
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < lookahead; i++) {
      const cand = pool[i];
      let penalty = 0;

      // Consecutive same-category streak penalty
      if (cand.category && recentCategories.length > 0 && recentCategories[recentCategories.length - 1] === cand.category) {
        penalty += 0.08;
        if (recentCategories.length > 1 && recentCategories[recentCategories.length - 2] === cand.category) {
          penalty += 0.12;
        }
      }

      // Consecutive same-source streak penalty
      if (cand.source && recentSources.length > 0 && recentSources[recentSources.length - 1] === cand.source) {
        penalty += 0.07;
        if (recentSources.length > 1 && recentSources[recentSources.length - 2] === cand.source) {
          penalty += 0.10;
        }
      }

      // Recent-3 window repetition penalty
      if (cand.source && recentSources.slice(-3).filter((s) => s === cand.source).length >= 2) {
        penalty += 0.04;
      }

      const adjusted = cand.baseScore - penalty;
      if (adjusted > bestAdjusted + 1e-6) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const [chosen] = pool.splice(bestIdx, 1);
    result.push(chosen.entry);
    recentCategories.push(chosen.category);
    recentSources.push(chosen.source);
  }

  return result;
}

export async function loadInterestProfile(): Promise<UserInterestProfile> {
  try {
    const saved = await getPreference<UserInterestProfile | null>(
      PREFERENCE_KEYS.USER_INTEREST_PROFILE,
      null
    );
    if (saved && typeof saved === 'object' && saved.categories && saved.keywords) {
      return saved;
    }
  } catch (err) {
    console.error('Failed to load user interest profile:', err);
  }
  return createEmptyInterestProfile();
}

export async function saveInterestProfile(profile: UserInterestProfile): Promise<UserInterestProfile> {
  return setPreference(PREFERENCE_KEYS.USER_INTEREST_PROFILE, profile);
}

export async function resetInterestProfile(): Promise<UserInterestProfile> {
  const empty = createEmptyInterestProfile();
  return setPreference(PREFERENCE_KEYS.USER_INTEREST_PROFILE, empty);
}

/**
 * Generates human-readable Bangla explanation tags for why an article was recommended ("কেন দেখানো হচ্ছে?").
 */
export function explainArticleInterest(
  article: Partial<NewsArticle> | null | undefined,
  profile: UserInterestProfile | null | undefined,
  followedTopics: string[] = [],
  now: number = Date.now()
): string[] {
  if (!article) return [];
  const reasons: string[] = [];

  const haystack = normalizeBanglaText(
    `${article.title || ''} ${article.summary || article.shortContent || ''}`
  ).toLowerCase();
  const articleText = buildArticleEmbeddingText(article);
  const articleVec = articleText.length >= 6 ? computeBuiltinSemanticVector(articleText) : null;

  for (const topic of followedTopics) {
    const normTopic = normalizeBanglaText(topic).toLowerCase();
    if (!normTopic) continue;
    if (haystack.includes(normTopic)) {
      reasons.push(`ফলো করা টপিক: ${topic}`);
      break;
    }
    if (articleVec && matchSemanticTopic(normTopic, articleVec, 0.34).matched) {
      reasons.push(`“${topic}” বিষয়ের সাথে অর্থভিত্তিক মিল`);
      break;
    }
  }

  if (profile && profile.totalSignals > 0) {
    const categoryKey = article.category ? normalizeCategoryId(article.category) : '';
    if (categoryKey && categoryKey !== 'All') {
      const catScore = decayFeatureScore(profile.categories[categoryKey], CATEGORY_HALF_LIFE_MS, now);
      if (catScore >= 0.45) {
        reasons.push(`আপনার পছন্দের বিভাগ (${categoryKey})`);
      }
    }

    const keywords = extractInterestKeywords(article);
    const matchedKw = keywords
      .map((kw) => ({ kw, score: decayFeatureScore(profile.keywords[kw], KEYWORD_HALF_LIFE_MS, now) }))
      .filter((k) => k.score >= 0.4)
      .sort((a, b) => b.score - a.score)[0];
    if (matchedKw) {
      reasons.push(`সাম্প্রতিক পড়া “${matchedKw.kw}” খবরের সাথে মিলে`);
    }

    const sourceKey = (article.sourceId || article.source || '').trim().toLowerCase();
    if (sourceKey && decayFeatureScore(profile.sources[sourceKey], SOURCE_HALF_LIFE_MS, now) >= 0.5) {
      reasons.push(`প্রিয় উৎস: ${article.source || sourceKey}`);
    }

    if (articleVec && (profile.interestVectors?.length || profile.interestVector?.length)) {
      const sim = scoreAgainstTasteVectors(articleVec, profile.interestVectors, profile.interestVector);
      if (sim >= 0.34 && reasons.length === 0) {
        reasons.push('আপনার পড়ার ধরন অনুযায়ী অর্থভিত্তিক মিল');
      }
    }
  }

  const pubTs = getValidTimestamp(article);
  if (pubTs !== null && (now - pubTs) < 2 * 60 * 60 * 1000) {
    reasons.push('সাম্প্রতিক ব্রেকিং খবর');
  }

  return reasons.slice(0, 3);
}
