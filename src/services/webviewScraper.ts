import { invoke } from '@tauri-apps/api/core';
import {
    clearHostChallengeDetected,
    isChallengeHtml,
    markHostChallengeDetected,
} from './scraperHttp';
import {
    normalizeHostname,
    recordDomainScraperOutcome,
} from './database/repositories/scraperProfileRepository';

// Progressive-enhancement JS-rendered HTML scraper.
// Uses a hidden off-screen Tauri WebView on desktop builds; safely returns null in browsers.

const VERIFIED_HOST_TTL_MS = 60 * 60 * 1000;
const verifiedWebviewHosts = new Map<string, number>();

export function isTauriDesktop(): boolean {
    return (
        typeof window !== 'undefined' &&
        Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
    );
}

export function markHostVerifiedInWebview(urlOrHost: string | null | undefined, now = Date.now()): void {
    const host = normalizeHostname(urlOrHost);
    if (!host) return;
    verifiedWebviewHosts.set(host, now);
    clearHostChallengeDetected(host);
}

export function isHostVerifiedInWebview(urlOrHost: string | null | undefined, now = Date.now()): boolean {
    const host = normalizeHostname(urlOrHost);
    if (!host) return false;
    const ts = verifiedWebviewHosts.get(host);
    if (!ts) return false;
    if (now - ts > VERIFIED_HOST_TTL_MS) {
        verifiedWebviewHosts.delete(host);
        return false;
    }
    return true;
}

export interface VerifyWebviewResult {
    html: string | null;
    cancelled: boolean;
    error: string | null;
}

/**
 * Opens a visible Tauri WebView window so the user can complete a Cloudflare
 * or human-verification check directly. Returns the rendered HTML once the
 * challenge clears, and persists `requiresWebview = true` for the domain so
 * subsequent background fetches reuse the WebView's `cf_clearance` cookie.
 */
export async function verifyAndScrapeHtml(
    url: string,
    signal?: AbortSignal,
    timeoutMs: number = 120000
): Promise<VerifyWebviewResult> {
    if (!url || !isTauriDesktop()) {
        return {
            html: null,
            cancelled: false,
            error: 'এই সুবিধাটি শুধুমাত্র ডেস্কটপ অ্যাপে (Tauri) কাজ করে।',
        };
    }
    if (signal?.aborted) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
    }

    try {
        const invokePromise = invoke<string>('verify_and_scrape_html', {
            url,
            timeoutMs,
        });

        const html = !signal
            ? await invokePromise
            : await new Promise<string>((resolve, reject) => {
                  const onAbort = () => {
                      const err = new Error('The operation was aborted.');
                      err.name = 'AbortError';
                      reject(err);
                  };
                  signal.addEventListener('abort', onAbort, { once: true });
                  invokePromise
                      .then((res) => {
                          signal.removeEventListener('abort', onAbort);
                          resolve(res);
                      })
                      .catch((err) => {
                          signal.removeEventListener('abort', onAbort);
                          reject(err);
                      });
              });

        if (typeof html === 'string' && html.length > 0 && !isChallengeHtml(html)) {
            markHostVerifiedInWebview(url);
            recordDomainScraperOutcome(url, {
                success: true,
                usedWebview: true,
            }).catch(() => {});
            return { html, cancelled: false, error: null };
        }

        markHostChallengeDetected(url);
        return {
            html: null,
            cancelled: false,
            error: 'যাচাইকরণ সম্পন্ন হয়নি। আবার চেষ্টা করুন।',
        };
    } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'AbortError') {
            throw err;
        }
        const message = typeof err === 'string' ? err : (err instanceof Error ? err.message : String(err));
        console.error('[verifyAndScrapeHtml] Verification command failed:', message);
        const cancelled = /cancelled by user/i.test(message);
        return {
            html: null,
            cancelled,
            error: cancelled
                ? 'যাচাইকরণ বাতিল করা হয়েছে।'
                : /timed out/i.test(message)
                  ? 'যাচাইকরণের সময় শেষ হয়ে গেছে। আবার চেষ্টা করুন।'
                  : `যাচাইকরণ উইন্ডো খোলা/লোড করা যায়নি (${message})।`,
        };
    }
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
        const invokePromise = invoke<string>('scrape_rendered_html', {
            url,
            timeoutMs,
        });

        const rawHtml = !signal
            ? await invokePromise
            : await new Promise<string | null>((resolve, reject) => {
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

        if (!rawHtml || typeof rawHtml !== 'string' || rawHtml.length === 0) {
            return null;
        }
        if (isChallengeHtml(rawHtml)) {
            markHostChallengeDetected(url);
            return null;
        }
        clearHostChallengeDetected(url);
        return rawHtml;
    } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'AbortError') {
            throw err;
        }
        return null;
    }
}
