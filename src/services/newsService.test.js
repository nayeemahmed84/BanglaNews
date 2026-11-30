import { describe, it, expect, vi } from 'vitest';
import { fetchNewsWithStatus, SOURCE_CONCURRENCY_LIMIT } from './newsService';

const makeSources = (count) =>
    Array.from({ length: count }, (_, idx) => ({
        id: `src-${idx + 1}`,
        name: `Source ${idx + 1}`,
        url: `https://example.com/rss-${idx + 1}.xml`,
        homepage: `https://example.com/${idx + 1}`,
        color: '#000000'
    }));

describe('fetchNewsWithStatus bounded concurrency & cancellation', () => {
    it('never exceeds the configured concurrency limit and reports completion-order progress', async () => {
        const sources = makeSources(6);
        let active = 0;
        let peakActive = 0;
        const completionOrder = [];
        const progressEvents = [];

        const delays = {
            'src-1': 60,
            'src-2': 10,
            'src-3': 30,
            'src-4': 5,
            'src-5': 15,
            'src-6': 20
        };

        const sourceFetcher = async (source) => {
            active++;
            peakActive = Math.max(peakActive, active);
            await new Promise((r) => setTimeout(r, delays[source.id]));
            active--;
            completionOrder.push(source.id);
            return [
                {
                    id: `https://example.com/${source.id}/1`,
                    link: `https://example.com/${source.id}/1`,
                    title: `Item from ${source.name}`,
                    pubDate: new Date(Date.now() - delays[source.id] * 1000),
                    sourceId: source.id,
                    source: source.name
                }
            ];
        };

        const result = await fetchNewsWithStatus(
            sources,
            (current, total, status) => {
                progressEvents.push({ current, total, sourceId: status.sourceId });
            },
            { concurrency: 2, sourceFetcher }
        );

        expect(SOURCE_CONCURRENCY_LIMIT).toBeGreaterThanOrEqual(2);
        expect(peakActive).toBeLessThanOrEqual(2);
        expect(result.items).toHaveLength(6);
        expect(result.failedSources).toHaveLength(0);
        // src-2 (10ms) must finish before src-1 (60ms)
        expect(completionOrder.indexOf('src-2')).toBeLessThan(completionOrder.indexOf('src-1'));
        expect(progressEvents.map((e) => e.current)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(progressEvents.every((e) => e.total === 6)).toBe(true);
    });

    it('preserves partial feed items and records failed sources', async () => {
        const sources = makeSources(3);
        const sourceFetcher = async (source) => {
            if (source.id === 'src-2') {
                throw new Error('Network timeout');
            }
            return [
                {
                    id: `https://example.com/${source.id}/a`,
                    link: `https://example.com/${source.id}/a`,
                    title: `Headline ${source.id}`,
                    pubDate: new Date(),
                    sourceId: source.id,
                    source: source.name
                }
            ];
        };

        const result = await fetchNewsWithStatus(sources, null, { concurrency: 3, sourceFetcher });

        expect(result.items).toHaveLength(2);
        expect(result.failedSources).toHaveLength(1);
        expect(result.failedSources[0].sourceId).toBe('src-2');
        expect(result.failedSources[0].error).toContain('Network timeout');
    });

    it('cancels pending work when aborted and does not report stale progress', async () => {
        const sources = makeSources(5);
        const controller = new AbortController();
        const started = [];
        const onProgress = vi.fn();

        const sourceFetcher = async (source, { signal }) => {
            started.push(source.id);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    resolve([
                        {
                            id: `https://example.com/${source.id}/1`,
                            link: `https://example.com/${source.id}/1`,
                            title: source.name,
                            pubDate: new Date(),
                            sourceId: source.id
                        }
                    ]);
                }, 50);

                signal?.addEventListener(
                    'abort',
                    () => {
                        clearTimeout(timer);
                        const err = new Error('Aborted');
                        err.name = 'AbortError';
                        reject(err);
                    },
                    { once: true }
                );
            });
        };

        const promise = fetchNewsWithStatus(sources, onProgress, {
            concurrency: 2,
            signal: controller.signal,
            sourceFetcher
        });

        setTimeout(() => controller.abort(), 10);

        await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
        expect(started.length).toBeLessThanOrEqual(2);
        expect(onProgress).not.toHaveBeenCalled();
    });
});
