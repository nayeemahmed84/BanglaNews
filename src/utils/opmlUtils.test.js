import { describe, it, expect } from 'vitest';
import { exportSourcesToOpml, parseOpmlSources } from './opmlUtils';

describe('OPML export & import utilities', () => {
    it('round-trips sources cleanly through OPML 2.0 XML', () => {
        const input = [
            {
                id: 'prothom-alo',
                name: 'প্রথম আলো & খবর',
                url: 'https://www.prothomalo.com/feed/',
                homepage: 'https://www.prothomalo.com',
                color: '#ed1c24'
            },
            {
                id: 'bbc-bangla',
                name: 'বিবিসি বাংলা',
                url: 'https://feeds.bbci.co.uk/bengali/rss.xml',
                homepage: 'https://www.bbc.com/bengali',
                color: '#b80000'
            }
        ];

        const xml = exportSourcesToOpml(input);
        expect(xml).toContain('<opml version="2.0">');
        expect(xml).toContain('&amp;');

        const { sources, invalidCount } = parseOpmlSources(xml);
        expect(invalidCount).toBe(0);
        expect(sources).toHaveLength(2);
        expect(sources[0].name).toBe('প্রথম আলো & খবর');
        expect(sources[0].url).toBe('https://www.prothomalo.com/feed/');
        expect(sources[0].homepage).toBe('https://www.prothomalo.com/');
        expect(sources[1].url).toBe('https://feeds.bbci.co.uk/bengali/rss.xml');
    });

    it('deduplicates entries and ignores folder outlines without URLs', () => {
        const sample = `<?xml version="1.0" encoding="UTF-8"?>
        <opml version="2.0">
          <body>
            <outline text="Bangla">
              <outline text="Kaler Kantho" xmlUrl="https://www.kalerkantho.com/rss.xml" htmlUrl="https://www.kalerkantho.com" />
              <outline text="Kaler Kantho Duplicate" xmlUrl="https://kalerkantho.com/rss.xml" />
              <outline text="Invalid" xmlUrl="not a url" />
            </outline>
          </body>
        </opml>`;

        const { sources, invalidCount } = parseOpmlSources(sample);
        expect(sources).toHaveLength(1);
        expect(sources[0].name).toBe('Kaler Kantho');
        expect(invalidCount).toBe(1);
    });
});
