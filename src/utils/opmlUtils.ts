import {
  normalizeSourceUrl,
  generateSourceId,
  pickSourceColor,
  findDuplicateSource,
} from '../services/newsService';
import type { NewsSource } from '../types';

export interface ParsedOpmlResult {
  sources: NewsSource[];
  invalidCount: number;
}

const escapeXmlAttr = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/**
 * Serialize a list of BanglaNews source objects to OPML 2.0 XML.
 */
export const exportSourcesToOpml = (
  sources: Partial<NewsSource>[] = [],
  title: string = 'BanglaNews Subscriptions'
): string => {
  const created = new Date().toUTCString();
  const outlines = (Array.isArray(sources) ? sources : [])
    .filter((s) => s && (s.url || s.homepage))
    .map((source) => {
      const name = escapeXmlAttr(source.name || source.id || 'News Source');
      const xmlUrlAttr = source.url ? ` xmlUrl="${escapeXmlAttr(source.url)}"` : '';
      const htmlUrlAttr = source.homepage ? ` htmlUrl="${escapeXmlAttr(source.homepage)}"` : '';
      const typeAttr = source.url ? ' type="rss"' : ' type="link"';
      return `      <outline text="${name}" title="${name}"${typeAttr}${xmlUrlAttr}${htmlUrlAttr} />`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escapeXmlAttr(title)}</title>`,
    `    <dateCreated>${escapeXmlAttr(created)}</dateCreated>`,
    '  </head>',
    '  <body>',
    '    <outline text="BanglaNews" title="BanglaNews">',
    outlines,
    '    </outline>',
    '  </body>',
    '</opml>',
  ].join('\n');
};

/**
 * Parse an OPML XML string into normalized BanglaNews source objects.
 * Returns { sources, invalidCount }.
 */
export const parseOpmlSources = (opmlText: unknown): ParsedOpmlResult => {
  if (!opmlText || typeof opmlText !== 'string') {
    return { sources: [], invalidCount: 0 };
  }

  const trimmed = opmlText.replace(/^\uFEFF/, '').trim();
  if (!trimmed || !/<outline\b/i.test(trimmed)) {
    return { sources: [], invalidCount: 0 };
  }

  const parser = new DOMParser();
  let doc = parser.parseFromString(trimmed, 'application/xml');
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(trimmed, 'text/html');
  }

  const outlines = Array.from(doc.querySelectorAll('outline'));
  const parsedSources: NewsSource[] = [];
  let invalidCount = 0;

  for (const el of outlines) {
    const rawXmlUrl = el.getAttribute('xmlUrl') || el.getAttribute('xmlurl') || '';
    const rawHtmlUrl = el.getAttribute('htmlUrl') || el.getAttribute('htmlurl') || el.getAttribute('url') || '';

    // Skip category/folder container outlines that have no URLs
    if (!rawXmlUrl.trim() && !rawHtmlUrl.trim()) continue;

    const url = rawXmlUrl.trim() ? normalizeSourceUrl(rawXmlUrl) : null;
    let homepage = rawHtmlUrl.trim() ? normalizeSourceUrl(rawHtmlUrl) : null;

    if (!url && !homepage) {
      invalidCount++;
      continue;
    }

    if (!homepage && url) {
      try {
        homepage = new URL(url).origin;
      } catch {
        homepage = url;
      }
    }

    const rawName = (el.getAttribute('title') || el.getAttribute('text') || '').trim();
    let fallbackName = 'News Source';
    try {
      const targetUrl = homepage || url;
      if (targetUrl) {
        fallbackName = new URL(targetUrl).hostname.replace(/^www\./, '');
      }
    } catch {
      // keep fallback
    }

    const name = rawName || fallbackName;
    const baseId = generateSourceId(url || homepage);
    const candidate: NewsSource = {
      id: baseId,
      name,
      url,
      homepage: homepage ?? undefined,
      color: pickSourceColor(baseId),
      fetchMode: url ? 'rss' : 'scrape',
    };

    if (!findDuplicateSource(parsedSources as never[], candidate)) {
      parsedSources.push(candidate);
    }
  }

  return { sources: parsedSources, invalidCount };
};
