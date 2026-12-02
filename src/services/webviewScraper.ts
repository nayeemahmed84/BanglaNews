// Progressive-enhancement JS-rendered HTML scraper.
// Uses a hidden off-screen Tauri WebView on desktop builds; safely returns null in browsers.

export function isTauriDesktop(): boolean {
    return (
        typeof window !== 'undefined' &&
        Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
    );
}

/**
 * Fetches fully JS-rendered HTML using Tauri's hidden WebView command.
 * In web browsers, returns `null` immediately without throwing so the normal
 * HTTP/proxy scraper continues seamlessly.
 */
export async function scrapeRenderedHtml(
    url: string,
    signal?: AbortSignal,
    timeoutMs: number = 10000
): Promise<string | null> {
    if (!url || !isTauriDesktop() || signal?.aborted) {
        return null;
    }

    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const invokePromise = invoke<string>('scrape_rendered_html', {
            url,
            timeoutMs,
        });

        if (!signal) {
            const html = await invokePromise;
            return typeof html === 'string' && html.length > 0 ? html : null;
        }

        const html = await new Promise<string | null>((resolve, reject) => {
            const onAbort = () => {
                const err = new Error('The operation was aborted.');
                err.name = 'AbortError';
                reject(err);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            invokePromise
                .then((res) => {
                    signal.removeEventListener('abort', onAbort);
                    resolve(typeof res === 'string' && res.length > 0 ? res : null);
                })
                .catch(() => {
                    signal.removeEventListener('abort', onAbort);
                    resolve(null);
                });
        });

        return html;
    } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'AbortError') {
            throw err;
        }
        return null;
    }
}
