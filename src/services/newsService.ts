import { analyzeSentiment, getSmartCategory } from '../utils/textAnalysis';
import { filterAndRankArticles } from '../utils/searchUtils';
import {
  isBareUrlOnlyContent,
  isNonArticleMediaUrl,
  stripStandaloneMediaUrls,
} from '../utils/mediaArticleFilter';
import {
  parsePublicationDate,
  extractDateFromUrl,
  isWithinDateRange,
  compareByPubDateDesc,
  mergePublicationDate
} from '../utils/dateUtils';
import {
  fetchResilientText,
  fetchResilientTextWithMeta,
  isValidFeedPayload,
  isValidHtmlPayload,
  wasHostChallengeDetected,
  createAbortError,
  isAbortError,
  resolveUrl,
  resolveDocumentBaseUrl,
  extractBestImgSrc,
  isLikelyJunkImageUrl
} from './scraperHttp';
import {
  getDomainScraperProfile,
  getFeedHttpCache,
  saveFeedHttpCache,
} from './database/repositories/scraperProfileRepository';
import {
  isTauriDesktop,
  isHostVerifiedInWebview,
  scrapeRenderedHtml,
  verifyAndScrapeHtml,
} from './webviewScraper';
import {
  parseJsonFeed,
  parseWordPressPostsJson,
  parseNewsSitemapXml,
  fetchWordPressFeed,
  fetchNewsSitemapFeed,
} from './universalFeedDiscovery';
import {
  isGoogleNewsArticleUrl,
  resolveGoogleNewsUrl,
} from './googleNewsResolver';
import type { NewsArticle, NewsSource, FeedOption } from '../types';
import { logger } from './logger';

export interface FeedFetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  probeTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  allowOld?: boolean;
  maxAgeDays?: number;
}

export interface DiscoverSourceOptions extends FeedFetchOptions {
  onStage?: (stageText: string) => void;
  preloadedHtml?: string;
}

export interface SourceDiagnosticResult {
  ok: boolean;
  count: number;
  fetchMode: 'rss' | 'scrape' | 'google-news' | null;
  sampleHeadlines: string[];
  error: string | null;
  challengeRequired?: boolean;
}

export interface SourceFetchStatus {
  sourceId: string;
  sourceName: string;
  ok: boolean;
  count: number;
  error: string | null;
}

export interface FetchNewsResult {
  items: NewsArticle[];
  sourceStatuses: SourceFetchStatus[];
  failedSources: SourceFetchStatus[];
}

export type FetchProgressCallback = (
  completed: number,
  total: number,
  status: SourceFetchStatus
) => void;

export interface FetchNewsOptions {
  signal?: AbortSignal;
  concurrency?: number;
  sourceFetcher?: (
    source: NewsSource,
    options?: { signal?: AbortSignal; timeoutMs?: number; maxAgeDays?: number }
  ) => Promise<NewsArticle[]>;
  timeoutMs?: number;
  includeStatus?: boolean;
  maxAgeDays?: number;
}

interface ProbedFeedResult extends FeedOption {
  feedTitle: string;
  homepage: string;
}

type SourceLike = Partial<NewsSource> & {
  id: string;
  name: string;
};

const RATE_LIMIT_DELAY = 800;
export const SOURCE_CONCURRENCY_LIMIT = 3;
const REQUEST_TIMEOUT_MS = 8000;

export const DEFAULT_SOURCES: NewsSource[] = [
  {
    name: 'জাগো নিউজ ২৪',
    id: 'jago-news',
    url: 'https://www.jagonews24.com/rss/rss.xml',
    homepage: 'https://www.jagonews24.com',
    color: '#f68b1e'
  },
  {
    name: 'রাইজিংবিডি',
    id: 'risingbd',
    url: 'https://www.risingbd.com/rss/rss.xml',
    homepage: 'https://www.risingbd.com',
    color: '#dc2626'
  },
  {
    name: 'প্রথম আলো',
    id: 'prothom-alo',
    url: 'https://www.prothomalo.com/feed/',
    homepage: 'https://www.prothomalo.com',
    color: '#ed1c24'
  },
  {
    name: 'বিডিনিউজ২৪',
    id: 'bdnews24',
    url: 'https://bangla.bdnews24.com/news_sitemap.xml',
    homepage: 'https://bangla.bdnews24.com',
    color: '#be1e2d'
  },
  {
    name: 'সময় টিভি',
    id: 'somoy-tv',
    url: 'https://www.somoynews.tv/feed',
    homepage: 'https://www.somoynews.tv',
    color: '#1e40af'
  },
  {
    name: 'এনটিভি',
    id: 'ntv',
    url: 'https://www.ntvbd.com/feed',
    homepage: 'https://www.ntvbd.com',
    color: '#059669'
  },
  {
    name: 'চ্যানেল আই',
    id: 'channel-i',
    url: 'https://www.channelionline.com/feed',
    homepage: 'https://www.channelionline.com',
    color: '#7c3aed'
  },
  {
    name: 'ডেইলি স্টার বাংলা',
    id: 'daily-star',
    url: 'https://bangla.thedailystar.net/rss.xml',
    homepage: 'https://bangla.thedailystar.net',
    color: '#0891b2'
  },
  {
    name: 'বিবিসি বাংলা',
    id: 'bbc-bangla',
    url: 'https://feeds.bbci.co.uk/bengali/rss.xml',
    homepage: 'https://www.bbc.com/bengali',
    color: '#b80000'
  }
];

export const POPULAR_BANGLA_SOURCES: NewsSource[] = [
  {
    name: 'কালের কণ্ঠ',
    id: 'kaler-kantho',
    url: 'https://www.kalerkantho.com/rss.xml',
    homepage: 'https://www.kalerkantho.com',
    color: '#0f766e'
  },
  {
    name: 'যুগান্তর',
    id: 'jugantor',
    url: 'https://www.jugantor.com/feed/rss.xml',
    homepage: 'https://www.jugantor.com',
    color: '#1d4ed8'
  },
  {
    name: 'দৈনিক ইত্তেফাক',
    id: 'ittefaq',
    url: 'https://www.ittefaq.com.bd/feed',
    homepage: 'https://www.ittefaq.com.bd',
    color: '#b91c1c'
  },
  {
    name: 'সমকাল',
    id: 'samakal',
    url: 'https://samakal.com/feed',
    homepage: 'https://samakal.com',
    color: '#0369a1'
  },
  {
    name: 'বাংলা ট্রিবিউন',
    id: 'bangla-tribune',
    url: 'https://www.banglatribune.com/feed',
    homepage: 'https://www.banglatribune.com',
    color: '#991b1b'
  },
  {
    name: 'ঢাকা পোস্ট',
    id: 'dhaka-post',
    url: 'https://www.dhakapost.com/rss.xml',
    homepage: 'https://www.dhakapost.com',
    color: '#15803d'
  },
  {
    name: 'ঢাকা ট্রিবিউন',
    id: 'dhaka-tribune',
    url: 'https://www.dhakatribune.com/feed',
    homepage: 'https://www.dhakatribune.com',
    color: '#334155'
  },
  {
    name: 'মানবজমিন',
    id: 'mzamin',
    url: 'https://mzamin.com/feed',
    homepage: 'https://mzamin.com',
    color: '#c2410c'
  },
  {
    name: 'দেশ রূপান্তর',
    id: 'deshrupantor',
    url: 'https://www.deshrupantor.com/rss.xml',
    homepage: 'https://www.deshrupantor.com',
    color: '#be123c'
  },
  {
    name: 'বণিক বার্তা',
    id: 'bonikbarta',
    url: 'https://www.bonikbarta.com/feed',
    homepage: 'https://www.bonikbarta.com',
    color: '#1e3a8a'
  },
  {
    name: 'বাংলাদেশ প্রতিদিন',
    id: 'bd-pratidin',
    url: 'https://www.bd-pratidin.com/rss.xml',
    homepage: 'https://www.bd-pratidin.com',
    color: '#047857'
  },
  {
    name: 'চ্যানেল ২৪',
    id: 'channel24',
    url: 'https://www.channel24bd.tv/rss.xml',
    homepage: 'https://www.channel24bd.tv',
    color: '#4338ca'
  },
  {
    name: 'যমুনা টিভি',
    id: 'jamuna-tv',
    url: 'https://www.jamuna.tv/feed',
    homepage: 'https://www.jamuna.tv',
    color: '#7e22ce'
  },
  {
    name: 'ইনডিপেনডেন্ট টিভি',
    id: 'independent-tv',
    url: 'https://www.itvbd.com/rss.xml',
    homepage: 'https://www.itvbd.com',
    color: '#0284c7'
  },
  {
    name: 'একাত্তর টিভি',
    id: 'ekattor-tv',
    url: 'https://ekattor.tv/feed',
    homepage: 'https://ekattor.tv',
    color: '#dc2626'
  }
];

export const SOURCE_COLOR_PALETTE = [
  '#dc2626',
  '#ea580c',
  '#d97706',
  '#059669',
  '#0891b2',
  '#2563eb',
  '#4f46e5',
  '#7c3aed',
  '#be185d',
  '#0f766e'
];

export const pickSourceColor = (seed = ''): string => {
  const str = String(seed || '');
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return SOURCE_COLOR_PALETTE[Math.abs(hash) % SOURCE_COLOR_PALETTE.length];
};

export const normalizeSourceUrl = (rawUrl: string | null | undefined): string | null => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};

const FEED_PATH_SEGMENTS = new Set([
  'rss', 'feed', 'feeds', 'atom', 'xml', 'rss.xml', 'feed.xml', 'atom.xml',
  'index.xml', 'posts', 'default', 'all'
]);

export const generateSourceId = (rawUrl: string | null | undefined): string => {
  const normalized = normalizeSourceUrl(rawUrl);
  if (!normalized) {
    return String(rawUrl || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-source';
  }
  const parsed = new URL(normalized);
  const hostSlug = parsed.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.(com\.bd|org\.bd|net\.bd|co\.uk|com|org|net|tv|bd|info|news|io)$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const meaningfulSegments = parsed.pathname
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && !FEED_PATH_SEGMENTS.has(s) && !/\.(xml|rss|atom|html|htm|php)$/i.test(s))
    .slice(0, 2)
    .map((s) => s.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''))
    .filter(Boolean);

  if (meaningfulSegments.length > 0) {
    return `${hostSlug}-${meaningfulSegments.join('-')}`;
  }
  return hostSlug || parsed.hostname.toLowerCase();
};

const normalizeComparableUrl = (rawUrl: string | null | undefined): string => {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${path}${u.search}`;
  } catch {
    return String(rawUrl).trim().toLowerCase().replace(/\/+$/, '');
  }
};

export const findDuplicateSource = <T extends Partial<NewsSource>>(
  existingSources: T[] = [],
  candidate: Partial<NewsSource> = {}
): T | null => {
  if (!Array.isArray(existingSources) || !candidate) return null;
  const candId = String(candidate.id || '').trim().toLowerCase();
  const candFeed = normalizeComparableUrl(candidate.url);
  const candHome = normalizeComparableUrl(candidate.homepage);

  return existingSources.find((src) => {
    if (!src) return false;
    if (candId && String(src.id || '').trim().toLowerCase() === candId) return true;
    const srcFeed = normalizeComparableUrl(src.url);
    if (candFeed && srcFeed && candFeed === srcFeed) return true;
    const srcHome = normalizeComparableUrl(src.homepage);
    if (!candFeed && !srcFeed && candHome && srcHome && candHome === srcHome) return true;
    return false;
  }) || null;
};

const looksLikeFeedUrl = (rawUrl: string): boolean => {
  try {
    const u = new URL(rawUrl);
    const full = `${u.hostname}${u.pathname}${u.search}`.toLowerCase();
    return (
      /\.(xml|rss|atom)(\?|$)/i.test(u.pathname) ||
      /\/(rss|feed|feeds|atom)(\/|$)/i.test(u.pathname) ||
      /^feeds\./i.test(u.hostname) ||
      /[?&](feed|format)=(rss|rss2|atom|xml)/i.test(full)
    );
  } catch {
    return false;
  }
};

const isJunkFeedLink = (href: string, title = ''): boolean => {
  const combined = `${href} ${title}`.toLowerCase();
  return (
    /\/comments\/feed/i.test(combined) ||
    /comments\s+feed/i.test(combined) ||
    /oembed/i.test(combined) ||
    /wp-json/i.test(combined) ||
    /xmlrpc/i.test(combined) ||
    /\.json(\?|$)/i.test(href)
  );
};

const extractFeedMetadata = (rawXml: string, fallbackUrl: string): { title: string; homepage: string } => {
  const sanitized = sanitizeFeedXml(rawXml);
  const parser = new DOMParser();
  let doc = parser.parseFromString(sanitized, 'application/xml');
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(injectMissingXmlNamespaces(sanitized), 'application/xml');
  }
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(sanitized, 'text/html');
  }

  const channel: Element | Document = doc.querySelector('channel') || doc.querySelector('feed') || doc;
  const titleNode = findChildByLocalNames(channel, ['title']);
  const rawTitle = titleNode?.textContent?.replace(/\s+/g, ' ')?.trim() || '';
  const cleanTitle = decodeBasicEntities(rawTitle.replace(/<[^>]*>/g, '')).split(/[|–—]/)[0].trim();

  let homepage: string | null = null;
  const linkNodes = Array.from(channel.children || []).filter(
    (el) => (el.localName || el.tagName || '').toLowerCase() === 'link'
  );
  for (const linkEl of linkNodes) {
    const rel = (linkEl.getAttribute('rel') || '').toLowerCase();
    const href = linkEl.getAttribute('href');
    if (href && (!rel || rel === 'alternate')) {
      const resolved = resolveUrl(href, fallbackUrl);
      if (resolved && !looksLikeFeedUrl(resolved)) {
        homepage = resolved;
        break;
      }
    }
    const textLink = (linkEl.textContent || '').trim();
    const resolvedText = resolveUrl(textLink, fallbackUrl);
    if (resolvedText && !looksLikeFeedUrl(resolvedText)) {
      homepage = resolvedText;
      break;
    }
  }

  if (!homepage) {
    try {
      homepage = new URL(fallbackUrl).origin;
    } catch {
      homepage = fallbackUrl;
    }
  }

  return { title: cleanTitle, homepage };
};

const extractCleanSiteName = (doc: Document, fallbackHostname: string): string => {
  const ogSiteName = doc.querySelector('meta[property="og:site_name"]')?.getAttribute('content')?.trim();
  if (ogSiteName && ogSiteName.length >= 2 && ogSiteName.length <= 60) {
    return ogSiteName;
  }
  const appName = doc.querySelector('meta[name="application-name"]')?.getAttribute('content')?.trim();
  if (appName && appName.length >= 2 && appName.length <= 60) {
    return appName;
  }
  const rawTitle = doc.querySelector('title')?.textContent?.split(/[|–—-]/)[0]?.trim();
  if (rawTitle && rawTitle.length >= 2) {
    return rawTitle.slice(0, 60);
  }
  return fallbackHostname.replace(/^www\./, '');
};

const fetchFeedText = (url: string, options: FeedFetchOptions = {}): Promise<string | null> =>
  fetchResilientText(url, {
    signal: options.signal,
    timeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS,
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
    validate: isValidFeedPayload,
    fetchImpl: options.fetchImpl,
  });

const fetchPageHtmlWithMeta = (url: string, options: FeedFetchOptions = {}) =>
  fetchResilientTextWithMeta(url, {
    signal: options.signal,
    timeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    validate: isValidHtmlPayload,
    fetchImpl: options.fetchImpl,
  });

// Probe and validate a candidate RSS/Atom feed URL, returning parsed item count and sample headlines
const probeFeedCandidate = async (
  candidateUrl: string,
  label: string,
  tempSource: NewsSource,
  options: FeedFetchOptions = {}
): Promise<ProbedFeedResult> => {
  if (options.signal?.aborted) throw createAbortError();
  const xml = await fetchFeedText(candidateUrl, {
    ...options,
    timeoutMs: options.probeTimeoutMs || 5000,
  });
  if (!xml || !isValidFeedPayload(xml)) {
    throw new Error('Not a valid feed');
  }
  const items = parseFeedXml(xml, { ...tempSource, url: candidateUrl }, { allowOld: true });
  if (items.length === 0) {
    throw new Error('Feed has no items');
  }
  const meta = extractFeedMetadata(xml, candidateUrl);
  return {
    url: candidateUrl,
    title: label || meta.title || candidateUrl,
    feedTitle: meta.title,
    homepage: meta.homepage,
    itemCount: items.length,
    sampleHeadlines: items.slice(0, 3).map((item) => item.title),
  };
};

// Discover and verify a news source from a website URL or direct RSS/Atom feed URL
export const discoverSource = async (
  initialUrl: string,
  options: DiscoverSourceOptions = {}
): Promise<NewsSource> => {
  const { signal, onStage } = options;
  const reportStage = (stageText: string): void => {
    if (signal?.aborted) throw createAbortError();
    if (typeof onStage === 'function') onStage(stageText);
  };

  const url = normalizeSourceUrl(initialUrl);
  if (!url) {
    throw new Error('সঠিক ওয়েবসাইট বা RSS ফিডের লিংক দিন (যেমন: kalerkantho.com বা https://example.com/rss.xml)।');
  }

  const parsedUrl = new URL(url);
  const hostname = parsedUrl.hostname;
  const cleanHost = hostname.replace(/^www\./, '');
  const baseId = generateSourceId(url);
  const defaultColor = pickSourceColor(baseId);

  const buildFromDirectFeed = async (): Promise<NewsSource> => {
    reportStage('RSS/Atom ফিড যাচাই করা হচ্ছে...');
    const tempSource: NewsSource = { id: baseId, name: cleanHost, url, homepage: parsedUrl.origin, color: defaultColor };
    const probed = await probeFeedCandidate(url, '', tempSource, {
      ...options,
      probeTimeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS,
    });
    const resolvedHomepage = probed.homepage || parsedUrl.origin;
    const name = probed.feedTitle && probed.feedTitle.length >= 2 ? probed.feedTitle : cleanHost;
    const id = generateSourceId(url);
    return {
      name,
      id,
      url: probed.url,
      homepage: resolvedHomepage,
      color: pickSourceColor(id),
      fetchMode: 'rss',
      articleCount: probed.itemCount,
      sampleHeadlines: probed.sampleHeadlines,
      availableFeeds: [
        {
          url: probed.url,
          title: probed.title,
          itemCount: probed.itemCount,
          sampleHeadlines: probed.sampleHeadlines,
        },
      ],
    };
  };

  try {
    // 1. If the URL looks like a direct RSS/Atom feed, try parsing it as a feed first
    if (looksLikeFeedUrl(url)) {
      try {
        return await buildFromDirectFeed();
      } catch (feedErr) {
        if (isAbortError(feedErr) || signal?.aborted) throw createAbortError();
        // Fall through to HTML discovery in case it's a normal page with "/feed" in the path
      }
    }

    // 2. Fetch page HTML for link-tag discovery & homepage scraping
    reportStage('ওয়েবসাইট সংযোগ যাচাই করা হচ্ছে...');
    let html: string | null = options.preloadedHtml || null;
    let fetchedFinalUrl: string | null = null;
    if (!html) {
      try {
        const pageRes = await fetchPageHtmlWithMeta(url, options);
        html = pageRes.text;
        fetchedFinalUrl = pageRes.finalUrl ?? null;
      } catch (htmlErr) {
        if (isAbortError(htmlErr) || signal?.aborted) throw createAbortError();
        html = null;
      }
    }

    // 2b. On Tauri desktop, if this host is already verified or needs WebView, try hidden WebView
    if (!html && !options.fetchImpl && isTauriDesktop() && !signal?.aborted) {
      const profile = await getDomainScraperProfile(url).catch(() => null);
      if (profile?.requiresWebview || isHostVerifiedInWebview(url)) {
        html = await scrapeRenderedHtml(url, signal).catch(() => null);
      }
    }

    // 3. If HTML fetch failed (could be an unlabeled direct feed URL OR Cloudflare-blocked site)
    if (!html) {
      if (!looksLikeFeedUrl(url)) {
        try {
          return await buildFromDirectFeed();
        } catch (directFeedErr) {
          if (isAbortError(directFeedErr) || signal?.aborted) throw createAbortError();
        }
      }

      // Try Google News RSS fallback for Cloudflare/403-protected sites
      reportStage('সাইটটি সরাসরি ব্লক করেছে — Google News ফিড পরীক্ষা করা হচ্ছে...');
      const fallbackSource: NewsSource = {
        id: baseId,
        name: cleanHost,
        url: null,
        homepage: url,
        color: defaultColor,
      };
      const googleItems = await fetchFromGoogleNewsFallback(fallbackSource, { ...options, allowOld: true });
      if (googleItems.length > 0) {
        return {
          ...fallbackSource,
          fetchMode: 'google-news',
          articleCount: googleItems.length,
          sampleHeadlines: googleItems.slice(0, 3).map((item) => item.title),
          availableFeeds: [],
        };
      }

      throw new Error('সাইটটিতে সংযোগ করা যায়নি এবং Google News-এও এই ডোমেইনের খবর পাওয়া যায়নি।');
    }

    if (signal?.aborted) throw createAbortError();

    // 4. Parse HTML metadata and collect all candidate RSS/Atom <link> tags
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const effectiveHomepage = resolveDocumentBaseUrl(doc, url, fetchedFinalUrl) || url;
    let effectiveParsedUrl = parsedUrl;
    try {
      effectiveParsedUrl = new URL(effectiveHomepage);
    } catch {
      effectiveParsedUrl = parsedUrl;
    }
    const name = extractCleanSiteName(doc, effectiveParsedUrl.hostname);
    const tempSource: NewsSource = { id: baseId, name, url: null, homepage: effectiveHomepage, color: defaultColor };

    reportStage('RSS ফিড খোঁজা হচ্ছে...');
    const linkEls = Array.from(
      doc.querySelectorAll(
        'link[type="application/rss+xml"], link[type="application/atom+xml"], link[rel="alternate"][href*="rss"], link[rel="alternate"][href*="feed"]'
      )
    );

    const seenCandidates = new Set<string>();
    const linkCandidates: Array<{ url: string; title: string }> = [];
    for (const el of linkEls) {
      const rawHref = el.getAttribute('href');
      const resolved = resolveUrl(rawHref, effectiveHomepage);
      const title = (el.getAttribute('title') || '').trim();
      if (!resolved || seenCandidates.has(resolved) || isJunkFeedLink(resolved, title)) continue;
      seenCandidates.add(resolved);
      linkCandidates.push({ url: resolved, title });
      if (linkCandidates.length >= 6) break;
    }

    const validFeeds: ProbedFeedResult[] = [];

    if (linkCandidates.length > 0) {
      reportStage(`${linkCandidates.length}টি RSS ফিড যাচাই করা হচ্ছে...`);
      const linkResults = await Promise.allSettled(
        linkCandidates.map((cand) => probeFeedCandidate(cand.url, cand.title, tempSource, options))
      );
      if (signal?.aborted) throw createAbortError();

      for (const res of linkResults) {
        if (res.status === 'fulfilled') {
          validFeeds.push(res.value);
        }
      }
    }

    // 5. If no valid <link> feeds found, probe section-relative + common origin feed paths
    if (validFeeds.length === 0) {
      reportStage('সাধারণ RSS পাথ পরীক্ষা করা হচ্ছে...');
      const origin = effectiveParsedUrl.origin;
      const trimmedPath = effectiveParsedUrl.pathname.replace(/\/+$/, '');
      const candidateUrls: string[] = [];

      if (trimmedPath && trimmedPath !== '/') {
        candidateUrls.push(
          `${origin}${trimmedPath}/feed`,
          `${origin}${trimmedPath}/rss.xml`,
          `${origin}${trimmedPath}/feed/`
        );
      }

      const commonPaths = [
        '/rss/rss.xml',
        '/feed/',
        '/feed',
        '/rss.xml',
        '/rss',
        '/feed.xml',
        '/atom.xml',
        '/feeds/posts/default',
      ];
      for (const p of commonPaths) {
        candidateUrls.push(origin + p);
      }

      const uniquePaths = Array.from(new Set(candidateUrls)).filter((u) => !seenCandidates.has(u));

      for (let i = 0; i < uniquePaths.length && validFeeds.length === 0; i += 4) {
        if (signal?.aborted) throw createAbortError();
        const batch = uniquePaths.slice(i, i + 4);
        const results = await Promise.allSettled(
          batch.map((testUrl) => probeFeedCandidate(testUrl, '', tempSource, { ...options, probeTimeoutMs: 4500 }))
        );
        if (signal?.aborted) throw createAbortError();
        for (const res of results) {
          if (res.status === 'fulfilled') {
            validFeeds.push(res.value);
          }
        }
      }
    }

    // Sort valid feeds: prefer higher item count (and non-tag/category feeds implicitly)
    validFeeds.sort((a, b) => b.itemCount - a.itemCount);

    if (validFeeds.length > 0) {
      const primary = validFeeds[0];
      return {
        name,
        id: baseId,
        url: primary.url,
        homepage: effectiveHomepage,
        color: defaultColor,
        fetchMode: 'rss',
        articleCount: primary.itemCount,
        sampleHeadlines: primary.sampleHeadlines,
        availableFeeds: validFeeds.map((f) => ({
          url: f.url,
          title: f.title,
          itemCount: f.itemCount,
          sampleHeadlines: f.sampleHeadlines,
        })),
      };
    }

    // 6. No standard RSS feed: try WordPress REST API & Google News Sitemap before homepage scraping
    reportStage('WordPress API ও নিউজ সাইটম্যাপ পরীক্ষা করা হচ্ছে...');
    const wpDiscovered = await fetchWordPressFeed(effectiveParsedUrl.origin, tempSource, {
      ...options,
      timeoutMs: options.probeTimeoutMs || 5000,
    });
    if (wpDiscovered && wpDiscovered.items.length > 0) {
      return {
        name,
        id: baseId,
        url: wpDiscovered.apiUrl,
        homepage: effectiveHomepage,
        color: defaultColor,
        fetchMode: 'rss',
        articleCount: wpDiscovered.items.length,
        sampleHeadlines: wpDiscovered.items.slice(0, 3).map((item) => item.title),
        availableFeeds: [
          {
            url: wpDiscovered.apiUrl,
            title: 'WordPress REST API',
            itemCount: wpDiscovered.items.length,
            sampleHeadlines: wpDiscovered.items.slice(0, 3).map((item) => item.title),
          },
        ],
      };
    }

    const sitemapDiscovered = await fetchNewsSitemapFeed(effectiveParsedUrl.origin, tempSource, {
      ...options,
      timeoutMs: options.probeTimeoutMs || 5000,
    });
    if (sitemapDiscovered && sitemapDiscovered.items.length > 0) {
      return {
        name,
        id: baseId,
        url: sitemapDiscovered.sitemapUrl,
        homepage: effectiveHomepage,
        color: defaultColor,
        fetchMode: 'rss',
        articleCount: sitemapDiscovered.items.length,
        sampleHeadlines: sitemapDiscovered.items.slice(0, 3).map((item) => item.title),
        availableFeeds: [
          {
            url: sitemapDiscovered.sitemapUrl,
            title: 'News Sitemap',
            itemCount: sitemapDiscovered.items.length,
            sampleHeadlines: sitemapDiscovered.items.slice(0, 3).map((item) => item.title),
          },
        ],
      };
    }

    // 7. Verify homepage scraping yields headlines
    reportStage('ওয়েবপেজ থেকে খবর পরীক্ষা করা হচ্ছে...');
    const homeItems = parseHomepageHtml(html, tempSource, { finalUrl: fetchedFinalUrl });
    if (homeItems.length > 0) {
      return {
        name,
        id: baseId,
        url: null,
        homepage: effectiveHomepage,
        color: defaultColor,
        fetchMode: 'scrape',
        articleCount: homeItems.length,
        sampleHeadlines: homeItems.slice(0, 3).map((item) => item.title),
        availableFeeds: [],
      };
    }

    // 7. Last resort: Google News RSS fallback
    reportStage('Google News ফিড পরীক্ষা করা হচ্ছে...');
    const googleItems = await fetchFromGoogleNewsFallback(tempSource, { ...options, allowOld: true });
    if (googleItems.length > 0) {
      return {
        name,
        id: baseId,
        url: null,
        homepage: effectiveHomepage,
        color: defaultColor,
        fetchMode: 'google-news',
        articleCount: googleItems.length,
        sampleHeadlines: googleItems.slice(0, 3).map((item) => item.title),
        availableFeeds: [],
      };
    }

    throw new Error('এই সাইট থেকে কোনো খবর বা RSS ফিড পাওয়া যায়নি। সঠিক সংবাদ ওয়েবসাইট বা সরাসরি RSS লিংক দিন।');
  } catch (e) {
    if (isAbortError(e) || signal?.aborted) {
      throw createAbortError();
    }
    throw e instanceof Error ? e : new Error('সংবাদ উৎস যাচাই করতে ব্যর্থ হয়েছে।');
  }
};

// Test a single configured source and return live diagnostics
export const testSource = async (
  source: SourceLike | null | undefined,
  options: FeedFetchOptions = {}
): Promise<SourceDiagnosticResult> => {
  if (!source) {
    return { ok: false, count: 0, fetchMode: null, sampleHeadlines: [], error: 'অবৈধ সংবাদ উৎস' };
  }
  const { signal } = options;
  if (signal?.aborted) throw createAbortError();

  try {
    const [rssResult, homeResult] = await Promise.allSettled([
      fetchFromRSS(source, { ...options, allowOld: true }),
      scrapeHomepage(source, options),
    ]);
    if (signal?.aborted) throw createAbortError();

    const rssItems = rssResult.status === 'fulfilled' ? rssResult.value : [];
    const homeItems = homeResult.status === 'fulfilled' ? homeResult.value : [];

    if (rssItems.length > 0) {
      return {
        ok: true,
        count: rssItems.length,
        fetchMode: 'rss',
        sampleHeadlines: rssItems.slice(0, 3).map((item) => item.title),
        error: null,
      };
    }

    if (homeItems.length > 0) {
      return {
        ok: true,
        count: homeItems.length,
        fetchMode: 'scrape',
        sampleHeadlines: homeItems.slice(0, 3).map((item) => item.title),
        error: null,
      };
    }

    const googleItems = await fetchFromGoogleNewsFallback(source, { ...options, allowOld: true });
    if (signal?.aborted) throw createAbortError();

    if (googleItems.length > 0) {
      return {
        ok: true,
        count: googleItems.length,
        fetchMode: 'google-news',
        sampleHeadlines: googleItems.slice(0, 3).map((item) => item.title),
        error: null,
      };
    }

    return {
      ok: false,
      count: 0,
      fetchMode: null,
      sampleHeadlines: [],
      error: 'কোনো খবর পাওয়া যায়নি',
      challengeRequired: wasHostChallengeDetected(source.homepage || source.url),
    };
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw createAbortError();
    return {
      ok: false,
      count: 0,
      fetchMode: null,
      sampleHeadlines: [],
      error: err instanceof Error ? err.message : 'পরীক্ষা ব্যর্থ হয়েছে',
      challengeRequired: wasHostChallengeDetected(source.homepage || source.url),
    };
  }
};

/**
 * Opens an interactive Tauri verification window for a Cloudflare-protected site,
 * then runs source discovery using the verified HTML.
 */
export const discoverSourceWithVerification = async (
  initialUrl: string,
  options: DiscoverSourceOptions = {}
): Promise<NewsSource> => {
  const { signal, onStage } = options;
  const url = normalizeSourceUrl(initialUrl);
  if (!url) {
    throw new Error('সঠিক ওয়েবসাইট বা RSS ফিডের লিংক দিন।');
  }

  if (typeof onStage === 'function') {
    onStage('যাচাইকরণ উইন্ডো খোলা হয়েছে — Cloudflare যাচাই সম্পন্ন করুন...');
  }

  const verified = await verifyAndScrapeHtml(url, signal);
  if (!verified.html) {
    throw new Error(verified.error || 'যাচাইকরণ সম্পন্ন হয়নি।');
  }

  return discoverSource(url, {
    ...options,
    preloadedHtml: verified.html,
  });
};

/**
 * Opens an interactive Tauri verification window for an existing Cloudflare-protected source,
 * persists the WebView session cookies, and immediately tests/parses headlines from it.
 */
export const verifyAndTestSource = async (
  source: SourceLike | null | undefined,
  options: FeedFetchOptions = {}
): Promise<SourceDiagnosticResult> => {
  if (!source) {
    return { ok: false, count: 0, fetchMode: null, sampleHeadlines: [], error: 'অবৈধ সংবাদ উৎস' };
  }
  const targetUrl = source.homepage || source.url;
  if (!targetUrl) {
    return { ok: false, count: 0, fetchMode: null, sampleHeadlines: [], error: 'উৎসের কোনো লিংক নেই' };
  }

  const verified = await verifyAndScrapeHtml(targetUrl, options.signal);
  if (!verified.html) {
    return {
      ok: false,
      count: 0,
      fetchMode: null,
      sampleHeadlines: [],
      error: verified.error || 'যাচাইকরণ সম্পন্ন হয়নি।',
      challengeRequired: true,
    };
  }

  const homeItems = parseHomepageHtml(verified.html, source, options);
  if (homeItems.length > 0) {
    return {
      ok: true,
      count: homeItems.length,
      fetchMode: 'scrape',
      sampleHeadlines: homeItems.slice(0, 3).map((item) => item.title),
      error: null,
      challengeRequired: false,
    };
  }

  return testSource(source, options);
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

// Sanitize common real-world XML issues before feeding to DOMParser
export const sanitizeFeedXml = (rawText: string | null | undefined): string => {
  if (!rawText || typeof rawText !== 'string') return '';
  let text = rawText.replace(/^\uFEFF/, '');

  // Strip illegal XML 1.0 control characters
  // eslint-disable-next-line no-control-regex
  text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

  // Trim any stray text/warnings before the XML root tag
  const firstTagIdx = text.search(/<\?xml|<rss\b|<feed\b|<rdf:RDF\b/i);
  if (firstTagIdx > 0) {
    text = text.slice(firstTagIdx);
  }

  // Escape bare unescaped ampersands outside CDATA sections
  text = text.replace(/(<!\[CDATA\[[\s\S]*?\]\]>)|(&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);))/g, (match, cdata, amp) => {
    if (cdata) return cdata;
    return amp ? '&amp;' : match;
  });

  return text.trim();
};

const injectMissingXmlNamespaces = (xmlText: string): string => {
  const nsMap: Record<string, string> = {
    media: 'http://search.yahoo.com/mrss/',
    content: 'http://purl.org/rss/1.0/modules/content/',
    dc: 'http://purl.org/dc/elements/1.1/',
    atom: 'http://www.w3.org/2005/Atom',
    slash: 'http://purl.org/rss/1.0/modules/slash/',
  };

  return xmlText.replace(/<(rss|feed|rdf:RDF)(\s[^>]*)?>/i, (_full, tag: string, attrs = '') => {
    let extra = '';
    for (const [prefix, uri] of Object.entries(nsMap)) {
      const hasPrefixUsage = new RegExp(`<${prefix}:`, 'i').test(xmlText);
      const hasDeclaration = new RegExp(`xmlns:${prefix}\\s*=`, 'i').test(attrs);
      if (hasPrefixUsage && !hasDeclaration) {
        extra += ` xmlns:${prefix}="${uri}"`;
      }
    }
    return `<${tag}${attrs}${extra}>`;
  });
};

// Find child elements by local tag name (works reliably across XML namespaces and HTML fallback)
const findChildByLocalNames = (parent: Element | Document, names: string[]): Element | null => {
  const lowered = names.map((n) => n.toLowerCase());
  const children = parent.children || [];
  for (const child of children) {
    const local = (child.localName || child.tagName || '').toLowerCase();
    const tag = (child.tagName || '').toLowerCase();
    if (lowered.includes(local) || lowered.includes(tag)) {
      return child;
    }
  }
  return null;
};

const findAllByLocalNames = (parent: Element | Document, names: string[]): Element[] => {
  const lowered = names.map((n) => n.toLowerCase());
  const matches: Element[] = [];
  const all = parent.getElementsByTagName('*');
  for (const el of all) {
    const local = (el.localName || el.tagName || '').toLowerCase();
    const tag = (el.tagName || '').toLowerCase();
    if (lowered.includes(local) || lowered.includes(tag)) {
      matches.push(el);
    }
  }
  return matches;
};

const decodeBasicEntities = (str: unknown): string =>
  String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

// Enhanced image extraction scoped strictly to the individual feed item
const extractImageFromFeedItem = (item: Element, baseUrl?: string | null): string | null => {
  // 1. Enclosure (prefer explicit image MIME type, then image file extension, then any non-audio/video enclosure)
  const enclosures = findAllByLocalNames(item, ['enclosure']);
  for (const enc of enclosures) {
    const rawUrl = enc.getAttribute('url');
    const type = (enc.getAttribute('type') || '').toLowerCase();
    const resolved = resolveUrl(rawUrl, baseUrl);
    if (!resolved || isLikelyJunkImageUrl(resolved)) continue;
    if (type.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp|avif)(\?|$)/i.test(resolved)) {
      return resolved;
    }
  }

  // 2. media:content / media:thumbnail (supports nested media:group too)
  const mediaNodes = findAllByLocalNames(item, ['media:content', 'media:thumbnail', 'thumbnail', 'content']);
  for (const node of mediaNodes) {
    const medium = (node.getAttribute('medium') || '').toLowerCase();
    const type = (node.getAttribute('type') || '').toLowerCase();
    const rawUrl = node.getAttribute('url');
    if (!rawUrl) continue;
    if (medium && medium !== 'image') continue;
    if (type && !type.startsWith('image/')) continue;
    const resolved = resolveUrl(rawUrl, baseUrl);
    if (resolved && !isLikelyJunkImageUrl(resolved)) {
      return resolved;
    }
  }

  // 3. WordPress / custom RSS image tags (<image><url>, <featured-image>, <post-thumbnail>)
  const customImageEl = findChildByLocalNames(item, ['image', 'featured-image', 'post-thumbnail', 'thumb']);
  if (customImageEl) {
    const urlChild = findChildByLocalNames(customImageEl, ['url']);
    const candidate = urlChild?.textContent || customImageEl.getAttribute('url') || customImageEl.textContent;
    const resolved = resolveUrl(candidate, baseUrl);
    if (resolved && !isLikelyJunkImageUrl(resolved)) {
      return resolved;
    }
  }

  // 4. Search inside this item's description / content:encoded HTML for <img>
  const description = findChildByLocalNames(item, ['description', 'summary'])?.textContent || '';
  const encoded = findChildByLocalNames(item, ['content:encoded', 'encoded', 'content'])?.textContent || '';
  const itemHtml = `${encoded}\n${description}`;

  const imgPatterns = [
    /<img[^>]+(?:data-src|data-lazy-src|data-original|src)=["']([^"']+)["']/i,
    /<img[^>]+src=([^\s>]+)/i,
    /["'](https?:\/\/[^"'\s]+\.(?:jpg|jpeg|png|gif|webp|avif)(?:\?[^"'\s]*)?)["']/i,
  ];

  for (const pattern of imgPatterns) {
    const match = itemHtml.match(pattern);
    if (match && match[1]) {
      const resolved = resolveUrl(match[1].replace(/&amp;/g, '&'), baseUrl);
      if (resolved && !isLikelyJunkImageUrl(resolved)) {
        return resolved;
      }
    }
  }

  return null;
};

// Enhanced content extraction from an RSS/Atom item
const extractRawContentFromFeedItem = (item: Element): string => {
  const candidates = [
    findChildByLocalNames(item, ['content:encoded', 'encoded']),
    findChildByLocalNames(item, ['content']),
    findChildByLocalNames(item, ['description']),
    findChildByLocalNames(item, ['summary']),
  ];

  let content = '';
  for (const node of candidates) {
    const txt = node?.textContent?.trim();
    if (txt && txt.length > content.length) {
      content = txt;
    }
  }

  return decodeBasicEntities(
    content
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

const extractContentFromFeedItem = (item: Element): string => {
  const cleaned = stripStandaloneMediaUrls(extractRawContentFromFeedItem(item));
  return cleaned || 'বিস্তারিত পড়তে মূল সাইটে যান।';
};

// Extract link cleanly from RSS 2.0, Atom, or HTML-fallback item
const extractLinkFromFeedItem = (item: Element, baseUrl?: string | null): string => {
  const links = findAllByLocalNames(item, ['link']);
  // Prefer Atom rel="alternate"
  for (const linkEl of links) {
    const rel = (linkEl.getAttribute('rel') || '').toLowerCase();
    const href = linkEl.getAttribute('href');
    if (href && (!rel || rel === 'alternate')) {
      const resolved = resolveUrl(href, baseUrl);
      if (resolved) return resolved;
    }
  }

  for (const linkEl of links) {
    const textLink = (linkEl.textContent || '').trim();
    const resolved = resolveUrl(textLink, baseUrl);
    if (resolved) return resolved;

    // In HTML-mode fallback, <link> is a void element so the URL sits in the next text node!
    const nextSiblingText = linkEl.nextSibling?.nodeType === 3 ? (linkEl.nextSibling.textContent || '').trim() : '';
    const resolvedSibling = resolveUrl(nextSiblingText, baseUrl);
    if (resolvedSibling) return resolvedSibling;
  }

  // Fallback to <guid> when it is a URL
  const guidEl = findChildByLocalNames(item, ['guid', 'id']);
  const guidText = (guidEl?.textContent || '').trim();
  if (/^https?:\/\//i.test(guidText)) {
    return guidText;
  }

  return '';
};

// Parse RSS/Atom XML with sanitization + namespace repair + HTML fallback
export const parseFeedXml = (
  rawText: string | null | undefined,
  source: SourceLike,
  options: { allowOld?: boolean; maxAgeDays?: number; finalUrl?: string | null } = {}
): NewsArticle[] => {
  if (!rawText || (!rawText.includes('<item') && !rawText.includes('<entry'))) {
    return [];
  }

  const sanitized = sanitizeFeedXml(rawText);
  const parser = new DOMParser();

  let doc = parser.parseFromString(sanitized, 'application/xml');
  if (doc.querySelector('parsererror')) {
    const repaired = injectMissingXmlNamespaces(sanitized);
    doc = parser.parseFromString(repaired, 'application/xml');
  }

  // Final lenient fallback: HTML parser tolerates broken tags / unescaped entities
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(sanitized, 'text/html');
  }

  let items = Array.from(doc.querySelectorAll('item'));
  if (items.length === 0) {
    items = Array.from(doc.querySelectorAll('entry'));
  }
  if (items.length === 0) return [];

  const fallbackBase = options.finalUrl || source.homepage || source.url;
  const rootXmlBase = doc.documentElement?.getAttribute('xml:base')?.trim();
  const channelEl = doc.querySelector('channel') || doc.querySelector('feed');
  let channelLink: string | null = null;
  if (channelEl) {
    const channelLinkNodes = Array.from(channelEl.children || []).filter(
      (el) => (el.localName || el.tagName || '').toLowerCase() === 'link'
    );
    for (const linkEl of channelLinkNodes) {
      const rel = (linkEl.getAttribute('rel') || '').toLowerCase();
      const href = linkEl.getAttribute('href');
      const candidate = (href && (!rel || rel === 'alternate')) ? href : (linkEl.textContent || '').trim();
      const resolved = resolveUrl(candidate, fallbackBase);
      if (resolved && !looksLikeFeedUrl(resolved)) {
        channelLink = resolved;
        break;
      }
    }
  }
  const baseUrl = resolveUrl(rootXmlBase, fallbackBase) || channelLink || fallbackBase;
  const newsItems: NewsArticle[] = [];

  for (const item of items) {
    const rawTitle = findChildByLocalNames(item, ['title'])?.textContent || '';
    const title = decodeBasicEntities(rawTitle.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    if (!title) continue;

    const link = extractLinkFromFeedItem(item, baseUrl);
    if (isNonArticleMediaUrl(link)) continue;

    const dateEl = findChildByLocalNames(item, ['pubDate', 'published', 'updated', 'dc:date', 'date']);
    const pubDateStr = dateEl?.textContent?.trim() || '';
    const pubDate = parsePublicationDate(pubDateStr) || extractDateFromUrl(link);
    const isDateUnknown = !pubDate;
    const scrapedAt = Date.now();

    // Skip dated items older than maxAgeDays (default MAX_AGE_DAYS) unless allowOld is set (used for search).
    if (!options.allowOld && pubDate && !isWithinDateRange(pubDate, undefined, options.maxAgeDays)) continue;

    // Skip video/bytes items whose entire RSS body is just a bare URL (e.g., chorki.net/v1/bytes/...)
    const rawContent = extractRawContentFromFeedItem(item);
    if (isBareUrlOnlyContent(rawContent)) continue;

    const image = extractImageFromFeedItem(item, baseUrl);
    const content = extractContentFromFeedItem(item);

    newsItems.push({
      id: link || `${source.id}-${title.slice(0, 32)}-${newsItems.length}`,
      title,
      link,
      pubDate,
      isDateUnknown,
      fetchedAt: scrapedAt,
      cachedAt: scrapedAt,
      content,
      shortContent: content.substring(0, 150) + '...',
      image,
      source: source.name,
      sourceId: source.id,
      sourceColor: source.color,
      category: getSmartCategory(title + ' ' + content),
      sentiment: analyzeSentiment(title + ' ' + content),
      summary: null
    });
  }

  return newsItems;
};

// Extract headlines from JSON-LD (ItemList / NewsArticle) and Next.js __NEXT_DATA__
const extractStructuredHomepageItems = (
  doc: Document,
  source: SourceLike,
  options: { allowOld?: boolean; maxAgeDays?: number; baseUrl?: string | null } = {}
): NewsArticle[] => {
  const items: NewsArticle[] = [];
  const baseUrl = options.baseUrl || source.homepage;

  const pushCandidate = (
    rawTitle: unknown,
    rawLink: unknown,
    rawImage: unknown,
    rawDate: unknown,
    rawDesc: unknown
  ): void => {
    const title = decodeBasicEntities(String(rawTitle || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    const link = typeof rawLink === 'string' ? resolveUrl(rawLink, baseUrl) : null;
    if (!title || title.length < 15 || !link || isNonArticleMediaUrl(link)) return;

    const image = typeof rawImage === 'string' ? resolveUrl(rawImage, baseUrl) : null;
    const cleanImage = image && !isLikelyJunkImageUrl(image) ? image : null;
    const pubDate = (rawDate ? parsePublicationDate(rawDate as string | number | Date) : null) || extractDateFromUrl(link);
    if (!options.allowOld && pubDate && !isWithinDateRange(pubDate, undefined, options.maxAgeDays)) return;
    const scrapedAt = Date.now();
    const snippet = rawDesc ? String(rawDesc).trim().slice(0, 250) : title;

    items.push({
      id: link,
      title,
      link,
      pubDate: pubDate || null,
      isDateUnknown: !pubDate,
      fetchedAt: scrapedAt,
      cachedAt: scrapedAt,
      content: 'বিস্তারিত দেখতে ক্লিক করুন...',
      shortContent: 'বিস্তারিত দেখতে ক্লিক করুন...',
      image: cleanImage,
      source: source.name,
      sourceId: source.id,
      sourceColor: source.color,
      category: getSmartCategory(title + ' ' + snippet),
      sentiment: analyzeSentiment(title + ' ' + snippet),
      summary: null
    });
  };

  // 1. JSON-LD ItemList / NewsArticle
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
    try {
      const parsed: unknown = JSON.parse(script.textContent || '');
      const stack: unknown[] = [parsed];
      while (stack.length > 0) {
        const rawNode = stack.pop();
        if (!rawNode || typeof rawNode !== 'object') continue;
        if (Array.isArray(rawNode)) {
          rawNode.forEach((child) => stack.push(child));
          continue;
        }
        const node = rawNode as Record<string, unknown>;
        if (Array.isArray(node['@graph'])) {
          stack.push(node['@graph']);
        }
        if (Array.isArray(node.itemListElement)) {
          node.itemListElement.forEach((entry: unknown) => {
            const entryObj = entry as Record<string, unknown> | null;
            const target = (entryObj?.item || entryObj) as Record<string, unknown> | null;
            if (target && typeof target === 'object') {
              const imgField = target.image;
              const img = typeof imgField === 'string'
                ? imgField
                : Array.isArray(imgField)
                  ? (typeof imgField[0] === 'string' ? imgField[0] : (imgField[0] as { url?: string } | undefined)?.url)
                  : (imgField as { url?: string } | null)?.url;
              pushCandidate(
                target.headline || target.name,
                target.url || target['@id'],
                img,
                target.datePublished,
                target.description
              );
            }
          });
        }
        const type = String(node['@type'] || '');
        if (/Article|NewsArticle|ReportageNewsArticle/i.test(type) && (node.headline || node.name) && node.url) {
          const imgField = node.image;
          const img = typeof imgField === 'string'
            ? imgField
            : Array.isArray(imgField)
              ? (typeof imgField[0] === 'string' ? imgField[0] : (imgField[0] as { url?: string } | undefined)?.url)
              : (imgField as { url?: string } | null)?.url;
          pushCandidate(node.headline || node.name, node.url, img, node.datePublished, node.description);
        }
      }
    } catch {
      // ignore malformed JSON-LD
    }
  });

  // 2. Next.js __NEXT_DATA__ story collections (common on modern Bangla portals)
  const nextDataScript = doc.querySelector('script#__NEXT_DATA__');
  if (nextDataScript?.textContent) {
    try {
      const nextData = JSON.parse(nextDataScript.textContent) as Record<string, unknown>;
      const visited = new Set<object>();
      const walk = (rawObj: unknown, depth = 0): void => {
        if (!rawObj || typeof rawObj !== 'object' || depth > 8 || items.length >= 30) return;
        if (visited.has(rawObj)) return;
        visited.add(rawObj);

        if (Array.isArray(rawObj)) {
          for (const entry of rawObj) walk(entry, depth + 1);
          return;
        }

        const obj = rawObj as Record<string, unknown>;
        const headline = obj.headline || obj.title || obj.news_title;
        const rawUrl = obj.url || obj.canonical_url || obj.slug || obj.permalink;
        if (typeof headline === 'string' && headline.length >= 15 && typeof rawUrl === 'string' && rawUrl.length > 3) {
          const img = obj['hero-image-s3-key']
            ? null
            : (typeof obj.image === 'string'
                ? obj.image
                : (obj.image as { url?: string } | null)?.url || obj.thumbnail || obj.cover_image || obj.featured_image);
          const dt = obj.published_at || obj.datePublished || obj['published-at'] || obj.created_at;
          pushCandidate(headline, rawUrl, img, dt, obj.summary || obj.subheadline || obj.excerpt);
        }

        for (const val of Object.values(obj)) {
          if (val && typeof val === 'object') walk(val, depth + 1);
        }
      };
      walk(nextData.props || nextData);
    } catch {
      // ignore malformed __NEXT_DATA__
    }
  }

  return items;
};

const NON_ARTICLE_PATH_REGEX = /^\/(?:(?:tag|tags|category|categories|author|authors|about|contact|privacy|terms|login|register|search|video|videos|epaper|archive|rss|feed|wp-admin|wp-content)\/?$|(?:video|videos|multimedia\/video|photo-gallery|epaper|archive)\/)/i;

const KNOWN_SECTION_BADGES = new Set([
  'সারাবাংলা', 'সারা বাংলা', 'সারাদেশ', 'সারা দেশ', 'জাতীয়', 'জাতীয়', 'বাংলাদেশ',
  'রাজনীতি', 'আন্তর্জাতিক', 'বিশ্ব', 'খেলা', 'খেলাধুলা', 'ক্রিকেট', 'ফুটবল',
  'বিনোদন', 'অর্থনীতি', 'বাণিজ্য', 'অর্থ-বাণিজ্য', 'প্রযুক্তি', 'তথ্যপ্রযুক্তি',
  'বিজ্ঞান', 'মতামত', 'লাইফস্টাইল', 'জীবনযাপন', 'চাকরি', 'শিক্ষা', 'স্বাস্থ্য',
  'অপরাধ', 'নগরজীবন', 'রাজধানী', 'দেশ', 'দেশজুড়ে', 'দেশজুড়ে', 'প্রবাস', 'ধর্ম',
  'কৃষি', 'ভ্রমণ', 'ফিচার', 'সাহিত্য', 'সংস্কৃতি', 'সর্বশেষ', 'জনপ্রিয়', 'জনপ্রিয়',
  'ভিডিও', 'ছবি', 'ফটো', 'মাল্টিমিডিয়া', 'মাল্টিমিডিয়া', 'ক্যাম্পাস', 'আদালত',
  'আইন-আদালত', 'নির্বাচন', 'সম্পাদকীয়', 'সম্পাদকীয়',
  'national', 'international', 'politics', 'sports', 'entertainment', 'economy',
  'business', 'tech', 'technology', 'opinion', 'lifestyle', 'world', 'country',
  'crime', 'education', 'health', 'jobs', 'feature', 'video', 'latest', 'popular'
]);

const GLUED_TRAILING_BANGLA_BADGES = [
  'সারাবাংলা', 'সারাদেশ', 'জাতীয়', 'জাতীয়', 'রাজনীতি', 'আন্তর্জাতিক',
  'খেলাধুলা', 'বিনোদন', 'অর্থনীতি', 'বাণিজ্য', 'প্রযুক্তি', 'তথ্যপ্রযুক্তি',
  'লাইফস্টাইল', 'জীবনযাপন', 'মতামত', 'অপরাধ', 'স্বাস্থ্য', 'শিক্ষা', 'চাকরি',
  'নগরজীবন', 'রাজধানী', 'দেশজুড়ে', 'দেশজুড়ে', 'প্রবাস', 'ফিচার', 'মাল্টিমিডিয়া',
  'মাল্টিমিডিয়া', 'ক্যাম্পাস', 'সম্পাদকীয়', 'সম্পাদকীয়'
];

const GLUED_LEADING_RANK_REGEX = /^(?:[০-৯]{1,2}|[0-9]{1,2})(?!(?:শে|লা|রা|ঠা|তম|টি|টা|জন|দিন|মাস|বছর|ঘণ্টা|ঘন্টা|মিনিট|সেকেন্ড|টাকা|কোটি|লাখ|হাজার|শতাংশ|কেজি|লিটার|ডলার|নম্বর|নং))(?=[\u0985-\u09B9\u09DC-\u09DF])/;
const GLUED_TRAILING_BADGE_REGEX = new RegExp(`(?<=[\u0980-\u09FF])(?:${GLUED_TRAILING_BANGLA_BADGES.join('|')})$`);
const PURE_RANK_TEXT_REGEX = /^[০-৯0-9]{1,3}[.)।:\-]?$/;
const RELATIVE_TIME_BADGE_REGEX = /^(?:[০-৯0-9]+\s*(?:সেকেন্ড|মিনিট|ঘণ্টা|ঘন্টা|দিন|সপ্তাহ|মাস)\s*আগে|[0-9]+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days)\s*ago)$/i;

/**
 * Strips glued list-rank prefixes (e.g. "২১সরিষা...") and glued section-badge
 * suffixes (e.g. "...মৃত্যুসারাবাংলা") produced when DOM elements concatenate
 * without whitespace, while preserving legitimate numbers and words in headlines.
 */
export const cleanExtractedHeadline = (rawTitle: string | null | undefined): string => {
  if (!rawTitle) return '';
  let cleaned = String(rawTitle).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  const withoutLeadingRank = cleaned.replace(GLUED_LEADING_RANK_REGEX, '').trim();
  if (withoutLeadingRank.length >= 12) {
    cleaned = withoutLeadingRank;
  }

  const withoutTrailingBadge = cleaned.replace(GLUED_TRAILING_BADGE_REGEX, '').trim();
  if (withoutTrailingBadge.length >= 12) {
    cleaned = withoutTrailingBadge;
  }

  return cleaned.replace(/\s+/g, ' ').trim();
};

const stripAnchorNoiseNodes = (root: Element): void => {
  root.querySelectorAll(
    '.badge, .tag, .category, .cat, .cat-name, .category-name, .section, .topic, .kicker, .label, .time, .date, .time-ago, .news-time, .rank, .count, .serial, .sl, .num, .number, .index, .duration, .meta, time, svg'
  ).forEach((el) => el.remove());

  const leafCandidates = Array.from(root.querySelectorAll('span, div, small, em, i, b, strong, sup, sub, p'));
  for (const el of leafCandidates) {
    if (!root.contains(el) || el.children.length > 0) continue;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt) continue;

    const isNoise =
      PURE_RANK_TEXT_REGEX.test(txt) ||
      KNOWN_SECTION_BADGES.has(txt.toLowerCase()) ||
      RELATIVE_TIME_BADGE_REGEX.test(txt);

    if (!isNoise) continue;

    const fullTextLen = (root.textContent || '').replace(/\s+/g, ' ').trim().length;
    if (fullTextLen - txt.length >= 15) {
      el.remove();
    }
  }
};

// Parse homepage HTML into normalized news items (exported for unit testing)
export const parseHomepageHtml = (
  html: string | null | undefined,
  source: SourceLike | null | undefined,
  options: { allowOld?: boolean; maxAgeDays?: number; finalUrl?: string | null } = {}
): NewsArticle[] => {
  if (!html || !source?.homepage) return [];

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const baseUrl = resolveDocumentBaseUrl(doc, source.homepage, options.finalUrl) || source.homepage;
  const newsItems: NewsArticle[] = [];
  const seenLinks = new Set<string>();

  const addItem = (item: NewsArticle): void => {
    if (!item || !item.link) return;
    let normKey = item.link;
    try {
      const parsedUrl = new URL(item.link);
      normKey = parsedUrl.origin + parsedUrl.pathname.replace(/\/$/, '');
    } catch {
      // keep raw link
    }
    if (seenLinks.has(normKey)) return;
    seenLinks.add(normKey);
    newsItems.push(item);
  };

  // 1. Structured homepage data (JSON-LD & __NEXT_DATA__)
  for (const item of extractStructuredHomepageItems(doc, source, { ...options, baseUrl })) {
    addItem(item);
  }

  // 2. Strip navigation/footer/chrome before scanning DOM headlines
  doc.querySelectorAll('nav, footer, aside, .navbar, .menu, .main-menu, .footer, .breadcrumb, .social-links, script, style, noscript').forEach((el) => el.remove());

  // Support both "heading > a" and "a > heading" patterns
  const selectors = [
    'h1 a', 'h2 a', 'h3 a', 'h4 a', 'h5 a', 'h6 a',
    'a h1', 'a h2', 'a h3', 'a h4',
    '.news-title a', 'a .news-title',
    '.card-title a', 'a .card-title',
    '.title a', 'a .title',
    '.lead-news a', '.top-news a', '.post-title a',
    '.article-title a', '.entry-title a', '.headline a', 'a .headline',
    '.news-item a', '.story-title a', 'a .story-title', '.heading a',
    'article a'
  ];

  let candidates: Element[] = Array.from(doc.querySelectorAll(selectors.join(',')))
    .map((el) => (el.tagName === 'A' ? el : el.closest('a')))
    .filter((el): el is Element => Boolean(el));

  if (candidates.length === 0) {
    candidates = Array.from(doc.querySelectorAll('body a')).filter((el) => {
      const text = (el.textContent || '').trim();
      const href = el.getAttribute('href');
      return text.length > 20 && href && !href.startsWith('javascript:') && !href.startsWith('#');
    });
  }

  const extractCleanAnchorTitle = (anchor: Element): string => {
    const headingEl = anchor.querySelector('h1, h2, h3, h4, h5, h6, .news-title, .card-title, .title, .headline, .story-title');
    if (headingEl) {
      const headingClone = headingEl.cloneNode(true) as Element;
      stripAnchorNoiseNodes(headingClone);
      const headingText = cleanExtractedHeadline(headingClone.textContent);
      if (headingText.length >= 15) return headingText;
    }
    const clone = anchor.cloneNode(true) as Element;
    stripAnchorNoiseNodes(clone);
    return cleanExtractedHeadline(clone.textContent);
  };

  for (const anchor of candidates) {
    const title = extractCleanAnchorTitle(anchor);
    const rawHref = anchor.getAttribute('href');
    if (!title || title.length < 15 || title.length > 260 || !rawHref) continue;

    const link = resolveUrl(rawHref, baseUrl);
    if (!link) continue;

    try {
      const linkUrl = new URL(link);
      if (linkUrl.pathname === '/' || linkUrl.pathname.length < 3) continue;
      if (NON_ARTICLE_PATH_REGEX.test(linkUrl.pathname) || isNonArticleMediaUrl(link)) continue;
    } catch {
      continue;
    }

    // Find nearby image (inside anchor, card container, or previous sibling)
    let image = null;
    const anchorImg = anchor.querySelector('img');
    if (anchorImg) {
      image = extractBestImgSrc(anchorImg, baseUrl);
    }

    const parent = anchor.closest('article, li, .card, .news-item, .story-card, div') || anchor.parentElement;
    if (!image && parent) {
      const cardImg = parent.querySelector('img');
      if (cardImg) {
        image = extractBestImgSrc(cardImg, baseUrl);
      } else {
        const prev = parent.previousElementSibling;
        const prevImg = prev?.querySelector?.('img');
        if (prevImg) image = extractBestImgSrc(prevImg, baseUrl);
      }
    }

    const snippet = parent ? (parent.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 250) : title;

    let extractedDate = null;
    if (parent) {
      const timeEl = parent.querySelector('time');
      if (timeEl) {
        extractedDate = parsePublicationDate(timeEl.getAttribute('datetime') || timeEl.textContent);
      }
      if (!extractedDate) {
        const dateEl = parent.querySelector('[datetime], .time, .date, .time-ago, .news-time, .meta-time, .post-date, .published, .publish-time, .pub-date, .timestamp, .date-time');
        if (dateEl) {
          extractedDate = parsePublicationDate(dateEl.getAttribute('datetime') || dateEl.textContent);
        }
      }
      if (!extractedDate) {
        const relMatch = snippet.match(/[০-৯0-9]+\s*(?:সেকেন্ড|মিনিট|ঘণ্টা|ঘন্টা|দিন|সপ্তাহ|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days)\s*(?:আগে|পূর্বে|ago)/i);
        if (relMatch) {
          extractedDate = parsePublicationDate(relMatch[0]);
        }
      }
    }

    const pubDate = extractedDate || extractDateFromUrl(link) || null;
    if (!options.allowOld && pubDate && !isWithinDateRange(pubDate, undefined, options.maxAgeDays)) continue;
    const scrapedAt = Date.now();

    addItem({
      id: link,
      title,
      link,
      pubDate,
      isDateUnknown: !pubDate,
      fetchedAt: scrapedAt,
      cachedAt: scrapedAt,
      content: 'বিস্তারিত দেখতে ক্লিক করুন...',
      shortContent: 'বিস্তারিত দেখতে ক্লিক করুন...',
      image,
      source: source.name,
      sourceId: source.id,
      sourceColor: source.color,
      category: getSmartCategory(title + ' ' + snippet),
      sentiment: analyzeSentiment(title + ' ' + snippet),
      summary: null
    });

    if (newsItems.length >= 25) break;
  }

  return newsItems.slice(0, 25);
};

// Scrape homepage for headlines
const scrapeHomepage = async (source: SourceLike, options: FeedFetchOptions = {}): Promise<NewsArticle[]> => {
  if (!source.homepage) return [];
  if (options.signal?.aborted) throw createAbortError();

  console.log(`Trying homepage scraping for ${source.name}: ${source.homepage}`);

  try {
    const canUseWebview = !options.fetchImpl && isTauriDesktop();
    let html: string | null = null;
    let finalUrl: string | null = null;
    let triedWebview = false;

    // Fast-path: if this domain was verified or learned to require Tauri WebView, use it first
    if (canUseWebview) {
      const profile = await getDomainScraperProfile(source.homepage).catch(() => null);
      if (profile?.requiresWebview || isHostVerifiedInWebview(source.homepage)) {
        triedWebview = true;
        html = await scrapeRenderedHtml(source.homepage, options.signal).catch(() => null);
      }
    }

    if (!html) {
      const pageRes = await fetchPageHtmlWithMeta(source.homepage, options);
      html = pageRes.text;
      finalUrl = pageRes.finalUrl ?? null;
    }

    if (!html && canUseWebview && !triedWebview && !options.signal?.aborted) {
      html = await scrapeRenderedHtml(source.homepage, options.signal).catch(() => null);
    }

    if (!html) return [];

    const newsItems = parseHomepageHtml(html, source, { ...options, finalUrl });
    console.log(`✓ Scraped homepage for ${source.name}: ${newsItems.length} items`);
    return newsItems;
  } catch (err) {
    if (isAbortError(err) || options.signal?.aborted) throw createAbortError();
    console.warn(`Homepage scrape failed for ${source.name}:`, err);
    return [];
  }
};

const isValidUniversalFeedPayload = (text: string): boolean => {
  if (!text) return false;
  if (isValidFeedPayload(text)) return true;
  const trimmed = text.trim();
  if (/<urlset\b/i.test(trimmed)) return true;
  if (trimmed.startsWith('{') && trimmed.includes('"items"')) return true;
  if (trimmed.startsWith('[') && trimmed.includes('"link"')) return true;
  return false;
};

const fetchFromRSS = async (source: SourceLike, options: FeedFetchOptions = {}): Promise<NewsArticle[]> => {
  if (!source.url) return [];
  if (options.signal?.aborted) throw createAbortError();

  try {
    const cachedHttp = !options.fetchImpl && !options.allowOld
      ? await getFeedHttpCache(source.url).catch(() => null)
      : null;

    const res = await fetchResilientTextWithMeta(source.url, {
      signal: options.signal,
      timeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS,
      accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml, */*',
      validate: isValidUniversalFeedPayload,
      fetchImpl: options.fetchImpl,
      etag: cachedHttp?.etag ?? null,
      lastModified: cachedHttp?.lastModified ?? null,
    });

    if (res.notModified) {
      console.log(`✓ ${source.name}: 304 Not Modified (using local SQLite cache)`);
      return [];
    }

    const text = res.text;
    if (!text) {
      console.warn(`✗ ${source.name}: Feed invalid/empty`);
      return [];
    }

    if (!options.fetchImpl && (res.etag || res.lastModified)) {
      saveFeedHttpCache(source.url, res.etag, res.lastModified).catch(() => {});
    }

    const trimmed = text.trim();
    const safeSource = {
      id: source.id || 'custom',
      name: source.name || 'News',
      color: source.color || '#ed1c24',
      homepage: source.homepage,
      url: source.url,
    };

    let newsItems: NewsArticle[] = [];
    if (trimmed.startsWith('[')) {
      newsItems = parseWordPressPostsJson(trimmed, safeSource, options);
    } else if (trimmed.startsWith('{')) {
      newsItems = parseJsonFeed(trimmed, safeSource, options);
    } else if (/<urlset\b/i.test(trimmed)) {
      newsItems = parseNewsSitemapXml(trimmed, safeSource, options);
    } else if (trimmed.includes('<item') || trimmed.includes('<entry')) {
      newsItems = parseFeedXml(trimmed, source, { ...options, finalUrl: res.finalUrl });
    }

    if (newsItems.length === 0) {
      console.warn(`✗ ${source.name}: No feed items`);
      return [];
    }

    console.log(`✓ ${source.name}: ${newsItems.length} news (Feed)`);
    return newsItems;
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
    console.warn(`✗ ${source.name}: RSS failed (${error instanceof Error ? error.message : String(error)})`);
    return [];
  }
};

const MAX_GOOGLE_NEWS_ITEMS = 20;
const GOOGLE_NEWS_RESOLVE_CONCURRENCY = 4;

// Fallback via Google News RSS when a source has no discoverable direct RSS/homepage.
// Resolves each Google News redirect URL to the real publisher article URL and verifies
// the publisher actually serves readable HTML; if links cannot be decoded or the publisher
// blocks scraping (e.g. Cloudflare 403), returns [] rather than showing useless stubs.
const fetchFromGoogleNewsFallback = async (
  source: SourceLike,
  options: FeedFetchOptions = {}
): Promise<NewsArticle[]> => {
  const targetUrl = source.homepage || source.url;
  if (!targetUrl) return [];
  if (options.signal?.aborted) throw createAbortError();

  let hostname: string;
  try {
    hostname = new URL(targetUrl).hostname.replace(/^www\./, '');
  } catch {
    return [];
  }
  if (!hostname) return [];

  // Plain domain query (without `site:`) returns fresh indexed articles from Google News RSS
  const googleRssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(hostname)}&hl=bn&gl=BD&ceid=BD:bn`;
  try {
    const text = await fetchFeedText(googleRssUrl, options);
    if (!text || (!text.includes('<item') && !text.includes('<entry'))) {
      return [];
    }

    const rawItems = parseFeedXml(text, source, options).slice(0, MAX_GOOGLE_NEWS_ITEMS);
    if (rawItems.length === 0) return [];

    // 1. Probe-decode up to the first 3 items to find a real, non-media publisher URL
    let probeUrl: string | null = null;
    const preResolved = new Map<number, string | null>();
    const probeLimit = Math.min(3, rawItems.length);
    for (let i = 0; i < probeLimit; i++) {
      if (options.signal?.aborted) throw createAbortError();
      const rawLink = rawItems[i].link;
      const resolved = isGoogleNewsArticleUrl(rawLink)
        ? await resolveGoogleNewsUrl(rawLink, {
            signal: options.signal,
            fetchImpl: options.fetchImpl,
          })
        : rawLink;
      preResolved.set(i, resolved);
      if (resolved && !isGoogleNewsArticleUrl(resolved) && !isNonArticleMediaUrl(resolved)) {
        probeUrl = resolved;
        break;
      }
    }

    if (!probeUrl) {
      console.warn(`✗ ${source.name}: Google News links could not be decoded to publisher URLs — skipping`);
      return [];
    }

    // 2. Verify the destination publisher actually serves readable HTML (not Cloudflare 403 / CAPTCHA)
    const probeHtml = await fetchResilientText(probeUrl, {
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.probeTimeoutMs || 6500,
      proxyTimeoutMs: 5500,
      validate: isValidHtmlPayload,
      retries: 0,
    });
    if (options.signal?.aborted) throw createAbortError();

    if (!probeHtml) {
      console.warn(`✗ ${source.name}: Decoded publisher URL is blocked/unreadable (${probeUrl}) — skipping Google News fallback`);
      return [];
    }

    // 3. Resolve remaining Google News URLs with bounded concurrency, keeping only readable article URLs
    const resolvedItems: NewsArticle[] = [];
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < rawItems.length) {
        if (options.signal?.aborted) throw createAbortError();
        const idx = nextIndex++;
        const item = rawItems[idx];
        let realUrl: string | null;
        if (preResolved.has(idx)) {
          realUrl = preResolved.get(idx) ?? null;
        } else {
          realUrl = isGoogleNewsArticleUrl(item.link)
            ? await resolveGoogleNewsUrl(item.link, {
                signal: options.signal,
                fetchImpl: options.fetchImpl,
              })
            : item.link;
        }

        if (!realUrl || isGoogleNewsArticleUrl(realUrl) || isNonArticleMediaUrl(realUrl)) {
          continue;
        }

        // Strip Google News trailing " - Publisher Name" suffix from titles
        const cleanTitle = item.title.replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, '').trim() || item.title;
        const cleanImage = item.image && !isLikelyJunkImageUrl(item.image) ? item.image : null;

        resolvedItems.push({
          ...item,
          id: realUrl,
          link: realUrl,
          title: cleanTitle,
          content: 'বিস্তারিত দেখতে ক্লিক করুন...',
          shortContent: 'বিস্তারিত দেখতে ক্লিক করুন...',
          image: cleanImage,
        });
      }
    };

    const workers = Array.from(
      { length: Math.min(GOOGLE_NEWS_RESOLVE_CONCURRENCY, rawItems.length) },
      () => worker()
    );
    await Promise.all(workers);

    if (resolvedItems.length > 0) {
      console.log(`✓ ${source.name}: ${resolvedItems.length} news (Google News RSS resolved to full publisher URLs)`);
    }
    return resolvedItems;
  } catch (err) {
    if (isAbortError(err) || options.signal?.aborted) throw createAbortError();
    console.warn(`✗ ${source.name}: Google News fallback failed (${err instanceof Error ? err.message : String(err)})`);
    return [];
  }
};

const fetchSource = async (source: NewsSource, options: FeedFetchOptions = {}): Promise<NewsArticle[]> => {
  if (options.signal?.aborted) throw createAbortError();
  console.log(`Fetching ${source.name} from RSS and Homepage...`);

  // Parallel fetch RSS + Homepage
  const results = await Promise.allSettled([
    fetchFromRSS(source, options),
    scrapeHomepage(source, options)
  ]);

  if (options.signal?.aborted) throw createAbortError();

  const rssItems = results[0].status === 'fulfilled' ? results[0].value : [];
  const homeItems = results[1].status === 'fulfilled' ? results[1].value : [];

  // Prefer RSS items first when merging so richer RSS summaries/dates win cleanly
  let allItems = [...rssItems, ...homeItems];

  // If both direct RSS and homepage failed, try WordPress REST API -> News Sitemap -> Google News RSS
  if (allItems.length === 0 && (source.homepage || source.url)) {
    try {
      const origin = new URL(source.homepage || source.url || '').origin;
      const wpFallback = await fetchWordPressFeed(origin, source, options);
      if (wpFallback && wpFallback.items.length > 0) {
        allItems = wpFallback.items;
      } else {
        const sitemapFallback = await fetchNewsSitemapFeed(origin, source, options);
        if (sitemapFallback && sitemapFallback.items.length > 0) {
          allItems = sitemapFallback.items;
        }
      }
    } catch (err) {
      if (isAbortError(err) || options.signal?.aborted) throw createAbortError();
    }
  }

  if (allItems.length === 0) {
    const googleItems = await fetchFromGoogleNewsFallback(source, options);
    if (googleItems.length > 0) {
      allItems = googleItems;
    }
  }
  const uniqueItems: NewsArticle[] = [];
  const seenLinks = new Map<string, number>();

  for (const item of allItems) {
    let key = item.link;
    try {
      const url = new URL(item.link);
      key = url.origin + url.pathname.replace(/\/$/, '');
    } catch {
      // fallback to strict link check
    }

    if (!seenLinks.has(key)) {
      seenLinks.set(key, uniqueItems.length);
      uniqueItems.push(item);
    } else {
      const existingIdx = seenLinks.get(key)!;
      const existing = uniqueItems[existingIdx];
      const mergedDate = mergePublicationDate(existing, item);
      const betterContent =
        (item.content && item.content.length > (existing.content?.length || 0) && !item.content.includes('বিস্তারিত দেখতে ক্লিক করুন'))
          ? item.content
          : existing.content;
      const rawPubDate = mergedDate.pubDate ?? existing.pubDate ?? null;
      const normalizedPubDate = typeof rawPubDate === 'number' ? new Date(rawPubDate) : rawPubDate;
      uniqueItems[existingIdx] = {
        ...existing,
        ...mergedDate,
        pubDate: normalizedPubDate,
        content: betterContent,
        image: existing.image || item.image
      };
    }
  }

  const recentItems = options.allowOld
    ? uniqueItems
    : uniqueItems.filter((item) => item.isDateUnknown || !item.pubDate || isWithinDateRange(item.pubDate, undefined, options.maxAgeDays));

  console.log(`✓ ${source.name}: Total ${recentItems.length} unique items (Merged)`);
  return recentItems;
};

export const fetchNewsWithStatus = async (
  customSources: NewsSource[] | null = null,
  onProgress: FetchProgressCallback | null = null,
  options: FetchNewsOptions = {}
): Promise<FetchNewsResult> => {
  const {
    signal,
    concurrency = SOURCE_CONCURRENCY_LIMIT,
    sourceFetcher = fetchSource,
    timeoutMs = REQUEST_TIMEOUT_MS,
    maxAgeDays,
  } = options;

  if (signal?.aborted) {
    throw createAbortError();
  }

  const correlationId = logger.generateCorrelationId('news');
  const log = logger.createChildLogger({ correlationId });
  log.info('Starting news feed fetch', {
    sourceCount: customSources?.length ?? DEFAULT_SOURCES.length,
    concurrency,
  });

  const sourcesToFetch = Array.isArray(customSources) ? customSources : DEFAULT_SOURCES;
  const total = sourcesToFetch.length;
  console.log(`🔄 Fetching news from ${total} sources (concurrency=${concurrency})...`);

  if (total === 0) {
    return { items: [], sourceStatuses: [], failedSources: [] };
  }

  const itemsByIndex: NewsArticle[][] = new Array(total);
  const sourceStatuses: SourceFetchStatus[] = new Array(total);
  let nextIndex = 0;
  let completed = 0;

  const workerCount = Math.max(1, Math.min(concurrency, total));

  const runWorker = async (): Promise<void> => {
    while (nextIndex < total) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      const currentIndex = nextIndex++;
      const source = sourcesToFetch[currentIndex];

      try {
        const items = await sourceFetcher(source, { signal, timeoutMs, maxAgeDays });
        if (signal?.aborted) {
          throw createAbortError();
        }

        const safeItems = Array.isArray(items) ? items : [];
        itemsByIndex[currentIndex] = safeItems;
        const ok = safeItems.length > 0;
        sourceStatuses[currentIndex] = {
          sourceId: source.id,
          sourceName: source.name,
          ok,
          count: safeItems.length,
          error: ok ? null : 'কোনো সংবাদ পাওয়া যায়নি'
        };
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          throw createAbortError();
        }
        itemsByIndex[currentIndex] = [];
        sourceStatuses[currentIndex] = {
          sourceId: source.id,
          sourceName: source.name,
          ok: false,
          count: 0,
          error: err instanceof Error ? err.message : 'উৎস লোড করা যায়নি'
        };
      }

      completed++;
      if (onProgress && !signal?.aborted) {
        onProgress(completed, total, sourceStatuses[currentIndex]);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (signal?.aborted) {
    throw createAbortError();
  }

  const allNews: NewsArticle[] = [];
  const seenCanonicalLinks = new Map<string, number>();

  const getArticleRichness = (item: NewsArticle): number => {
    let score = 0;
    if (item.pubDate && !item.isDateUnknown) score += 4;
    if (item.image) score += 2;
    if (item.content && item.content.length > 80 && item.content !== 'বিস্তারিত দেখতে ক্লিক করুন...') score += 3;
    if (item.summary) score += 1;
    return score;
  };

  for (let i = 0; i < total; i++) {
    if (!Array.isArray(itemsByIndex[i])) continue;
    for (const item of itemsByIndex[i]) {
      if (item && !item.isDateUnknown && item.pubDate && !isWithinDateRange(item.pubDate, undefined, maxAgeDays)) {
        continue;
      }
      const canonicalLink = item?.link ? normalizeComparableUrl(item.link.split('?')[0]) : '';
      if (canonicalLink) {
        const existingIdx = seenCanonicalLinks.get(canonicalLink);
        if (existingIdx !== undefined) {
          if (getArticleRichness(item) > getArticleRichness(allNews[existingIdx])) {
            allNews[existingIdx] = item;
          }
          continue;
        }
        seenCanonicalLinks.set(canonicalLink, allNews.length);
      }
      allNews.push(item);
    }
  }

  allNews.sort(compareByPubDateDesc);
  const failedSources = sourceStatuses.filter((status) => status && !status.ok);
  log.info('Completed news feed fetch', {
    articleCount: allNews.length,
    failedSourceCount: failedSources.length,
  });

  console.log(`📰 Total news fetched: ${allNews.length} (${failedSources.length} sources failed)`);
  return {
    items: allNews,
    sourceStatuses,
    failedSources
  };
};

export function fetchNews(
  customSources?: NewsSource[] | null,
  onProgress?: FetchProgressCallback | null,
  options?: FetchNewsOptions & { includeStatus: true }
): Promise<FetchNewsResult>;
export function fetchNews(
  customSources?: NewsSource[] | null,
  onProgress?: FetchProgressCallback | null,
  options?: FetchNewsOptions & { includeStatus?: false }
): Promise<NewsArticle[]>;
export async function fetchNews(
  customSources: NewsSource[] | null = null,
  onProgress: FetchProgressCallback | null = null,
  options: FetchNewsOptions = {}
): Promise<NewsArticle[] | FetchNewsResult> {
  const result = await fetchNewsWithStatus(customSources, onProgress, options);
  return options.includeStatus ? result : result.items;
}

// Search across all sources (no date limit) and return items matching `query` in title or content
export const searchAllSources = async (
  query: string | null | undefined,
  customSources: NewsSource[] | null = null
): Promise<NewsArticle[]> => {
  if (!query || String(query).trim().length === 0) return [];
  const trimmedQuery = String(query).trim();
  const sourcesToFetch = customSources || DEFAULT_SOURCES;

  const allNews: NewsArticle[] = [];

  for (const source of sourcesToFetch) {
    try {
      const rssItems = await fetchFromRSS(source, { allowOld: true });
      allNews.push(...(rssItems || []));
      try {
        const homeItems = await scrapeHomepage(source);
        allNews.push(...(homeItems || []));
      } catch (e) {
        console.debug('[searchAllSources] homepage scrape failed for', source.id, e instanceof Error ? e.message : e);
      }
    } catch (e) {
      console.warn('Search fetch failed for', source.name, e);
    }
    await delay(RATE_LIMIT_DELAY);
  }

  const seen = new Set<string>();
  const unique: NewsArticle[] = [];
  for (const it of allNews) {
    const key = it.link || it.id;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(it);
    }
  }

  return filterAndRankArticles(unique, trimmedQuery);
};
