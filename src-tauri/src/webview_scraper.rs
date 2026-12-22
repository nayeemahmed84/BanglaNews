use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::Duration;
use tauri::{webview::PageLoadEvent, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::sync::{oneshot, Semaphore};

static SCRAPE_COUNTER: AtomicU64 = AtomicU64::new(1);
static SCRAPE_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();
static VERIFY_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

// Must match `app.windows[0].additionalBrowserArgs` in `tauri.conf.json` so Windows WebView2
// does not reject secondary windows with ERROR_INVALID_STATE (0x8007139F) for mismatched
// CoreWebView2EnvironmentOptions in the same user data folder.
const SHARED_BROWSER_ARGS: &str = "--autoplay-policy=document-user-activation-required";

fn scrape_semaphore() -> &'static Semaphore {
    SCRAPE_SEMAPHORE.get_or_init(|| Semaphore::new(1))
}

fn verify_semaphore() -> &'static Semaphore {
    VERIFY_SEMAPHORE.get_or_init(|| Semaphore::new(1))
}

#[derive(serde::Deserialize)]
struct TitleChunk {
    i: usize,
    n: usize,
    d: String,
}

struct ChunkCollector {
    total: Option<usize>,
    chunks: Vec<Option<String>>,
    sender: Option<oneshot::Sender<String>>,
}

impl ChunkCollector {
    fn new(sender: oneshot::Sender<String>) -> Self {
        Self {
            total: None,
            chunks: Vec::new(),
            sender: Some(sender),
        }
    }

    fn push(&mut self, chunk: TitleChunk) {
        if chunk.n == 0 || chunk.n > 200 || chunk.i >= chunk.n {
            return;
        }
        if self.total.is_none() {
            self.total = Some(chunk.n);
            self.chunks = vec![None; chunk.n];
        }
        if self.total != Some(chunk.n) {
            return;
        }
        self.chunks[chunk.i] = Some(chunk.d);

        if self.chunks.iter().all(|c| c.is_some()) {
            if let Some(tx) = self.sender.take() {
                let assembled = self
                    .chunks
                    .iter()
                    .filter_map(|c| c.as_deref())
                    .collect::<String>();
                let _ = tx.send(assembled);
            }
        }
    }
}

const MEDIA_SILENCE_INIT_SCRIPT: &str = r#"(function() {
    try {
        function silenceMedia(el) {
            if (!el) return;
            try {
                el.autoplay = false;
                el.muted = true;
                el.defaultMuted = true;
                el.volume = 0;
                if (typeof el.removeAttribute === 'function') {
                    el.removeAttribute('autoplay');
                }
                if (typeof el.pause === 'function') {
                    el.pause();
                }
            } catch (_) {}
        }

        if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype) {
            HTMLMediaElement.prototype.play = function() {
                silenceMedia(this);
                return Promise.resolve();
            };
        }

        function createSilentAudioContext(BaseCtx) {
            if (typeof BaseCtx !== 'function') return BaseCtx;
            return function SilentAudioContext() {
                var ctx = new BaseCtx();
                try { ctx.suspend(); } catch (_) {}
                try { ctx.resume = function() { return Promise.resolve(); }; } catch (_) {}
                return ctx;
            };
        }

        if (typeof window !== 'undefined') {
            if (typeof window.Audio === 'function') {
                window.Audio = function() {
                    var el = document.createElement('audio');
                    silenceMedia(el);
                    return el;
                };
            }
            if (typeof window.AudioContext === 'function') {
                window.AudioContext = createSilentAudioContext(window.AudioContext);
            }
            if (typeof window.webkitAudioContext === 'function') {
                window.webkitAudioContext = createSilentAudioContext(window.webkitAudioContext);
            }
        }

        function neutralizeIframe(iframe) {
            if (!iframe || typeof iframe.getAttribute !== 'function') return;
            try {
                var src = iframe.getAttribute('src');
                if (!src) return;
                if (/[?&]autoplay=1\b/i.test(src) || /[?&]mute=0\b/i.test(src)) {
                    var updated = src
                        .replace(/([?&])autoplay=1\b/gi, '$1autoplay=0')
                        .replace(/([?&])mute=0\b/gi, '$1mute=1');
                    if (updated !== src) {
                        iframe.setAttribute('src', updated);
                    }
                }
            } catch (_) {}
        }

        function scanNode(root) {
            if (!root || typeof root.querySelectorAll !== 'function') return;
            var media = root.querySelectorAll('video, audio');
            for (var i = 0; i < media.length; i++) silenceMedia(media[i]);
            var frames = root.querySelectorAll('iframe');
            for (var j = 0; j < frames.length; j++) neutralizeIframe(frames[j]);
        }

        document.addEventListener('play', function(e) { silenceMedia(e.target); }, true);
        document.addEventListener('playing', function(e) { silenceMedia(e.target); }, true);
        document.addEventListener('loadedmetadata', function(e) { silenceMedia(e.target); }, true);
        document.addEventListener('DOMContentLoaded', function() { scanNode(document); }, true);

        if (typeof MutationObserver !== 'undefined') {
            var observer = new MutationObserver(function(mutations) {
                for (var i = 0; i < mutations.length; i++) {
                    var added = mutations[i].addedNodes;
                    if (!added) continue;
                    for (var j = 0; j < added.length; j++) {
                        var node = added[j];
                        if (!node || node.nodeType !== 1) continue;
                        var tag = (node.tagName || '').toUpperCase();
                        if (tag === 'VIDEO' || tag === 'AUDIO') silenceMedia(node);
                        else if (tag === 'IFRAME') neutralizeIframe(node);
                        else scanNode(node);
                    }
                }
            });
            observer.observe(document.documentElement || document, { childList: true, subtree: true });
        }
    } catch (_) {}
})();"#;

/// Renders a JS-heavy news URL in a hidden off-screen Tauri WebView and returns
/// the settled `document.documentElement.outerHTML` so client-side SPAs can be
/// extracted cleanly without shipping a separate headless browser.
#[tauri::command]
pub async fn scrape_rendered_html(
    app: AppHandle,
    url: String,
    timeout_ms: Option<u64>,
) -> Result<String, String> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme: {other}")),
    }

    let _permit = scrape_semaphore()
        .acquire()
        .await
        .map_err(|_| "Scraper semaphore closed".to_string())?;

    let id = SCRAPE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let label = format!("bn-hidden-scraper-{id}");
    let prefix = format!("__BN_HTML_{id}__:");
    let effective_timeout = Duration::from_millis(timeout_ms.unwrap_or(10_000).clamp(2_500, 20_000));

    let (tx, rx) = oneshot::channel::<String>();
    let collector = Arc::new(Mutex::new(ChunkCollector::new(tx)));
    let collector_for_title = Arc::clone(&collector);
    let prefix_for_title = prefix.clone();

    let extract_script = format!(
        r#"(function() {{
            if (window.__bnScrapeSent) return;
            var started = Date.now();
            function sendHtml() {{
                if (window.__bnScrapeSent) return;
                window.__bnScrapeSent = true;
                try {{
                    var html = document.documentElement ? document.documentElement.outerHTML : '';
                    if (html.length > 1500000) html = html.slice(0, 1500000);
                    var chunkSize = 12000;
                    var total = Math.max(1, Math.ceil(html.length / chunkSize));
                    var prefix = {prefix_json};
                    var idx = 0;
                    function pushNext() {{
                        if (idx >= total) return;
                        var part = html.slice(idx * chunkSize, (idx + 1) * chunkSize);
                        document.title = prefix + JSON.stringify({{ i: idx, n: total, d: part }});
                        idx += 1;
                        if (idx < total) setTimeout(pushNext, 12);
                    }}
                    pushNext();
                }} catch (e) {{}}
            }}
            var bodySettledSince = 0;
            function looksLikeChallenge() {{
                try {{
                    var title = (document.title || '').trim();
                    if (/^(just a moment|attention required|checking your browser|access denied|ddos-guard|verify you are human)/i.test(title)) {{
                        return true;
                    }}
                    if (document.querySelector('#challenge-running, #challenge-stage, #cf-challenge-running, .cf-browser-verification, #cf-wrapper')) {{
                        return true;
                    }}
                }} catch (_) {{}}
                return false;
            }}
            function checkReady() {{
                var elapsed = Date.now() - started;
                if (looksLikeChallenge() && elapsed < 5000) {{
                    bodySettledSince = 0;
                    setTimeout(checkReady, 400);
                    return;
                }}
                var articleEl = document.querySelector('article, main, [itemprop="articleBody"], .story-content, .news-details, .dp2-body, .newsArticle, .jw_article_body, .dtl_content_block');
                var articleLen = (articleEl && articleEl.innerText) ? articleEl.innerText.trim().length : 0;
                var textLen = (document.body && document.body.innerText) ? document.body.innerText.trim().length : 0;
                if (articleLen >= 220 || elapsed >= 4500) {{
                    sendHtml();
                    return;
                }}
                if (textLen >= 350) {{
                    if (!bodySettledSince) bodySettledSince = Date.now();
                    if ((Date.now() - bodySettledSince) >= 900) {{
                        sendHtml();
                        return;
                    }}
                }} else {{
                    bodySettledSince = 0;
                }}
                setTimeout(checkReady, 300);
            }}
            setTimeout(checkReady, 500);
        }})();"#,
        prefix_json = serde_json::to_string(&prefix).unwrap_or_else(|_| "\"__BN_HTML__:\"".to_string())
    );

    let script_for_load = extract_script.clone();

    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed))
        .title("BanglaNews Background Loader")
        .visible(false)
        .skip_taskbar(true)
        .focused(false)
        .inner_size(1280.0, 900.0)
        .additional_browser_args(SHARED_BROWSER_ARGS)
        .initialization_script_for_all_frames(MEDIA_SILENCE_INIT_SCRIPT)
        .on_document_title_changed(move |_window, title| {
            if let Some(payload) = title.strip_prefix(&prefix_for_title) {
                if let Ok(chunk) = serde_json::from_str::<TitleChunk>(payload) {
                    if let Ok(mut guard) = collector_for_title.lock() {
                        guard.push(chunk);
                    }
                }
            }
        })
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let _ = window.eval(&script_for_load);
            }
        });

    let window = builder
        .build()
        .map_err(|e| format!("Failed to create hidden scraper webview: {e}"))?;

    let result = tokio::time::timeout(effective_timeout, rx).await;

    // Always clean up the hidden webview
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.destroy();
    } else {
        let _ = window.destroy();
    }

    match result {
        Ok(Ok(html)) if !html.trim().is_empty() => Ok(html),
        Ok(Ok(_)) => Err("Hidden webview returned empty HTML".to_string()),
        Ok(Err(_)) => Err("Hidden webview closed before returning HTML".to_string()),
        Err(_) => Err("Hidden webview timed out".to_string()),
    }
}

/// Opens a visible, centered Tauri WebView window so the user can complete
/// an interactive Cloudflare / human-verification check directly.
/// Once the challenge clears and real page content loads, extracts the rendered
/// HTML and closes the window automatically. Cookies (such as `cf_clearance`)
/// remain persisted in the app's WebView store for subsequent background scrapes.
#[tauri::command]
pub async fn verify_and_scrape_html(
    app: AppHandle,
    url: String,
    timeout_ms: Option<u64>,
) -> Result<String, String> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme: {other}")),
    }

    let host_display = parsed.host_str().unwrap_or("website").to_string();

    let _permit = verify_semaphore()
        .acquire()
        .await
        .map_err(|_| "Verification semaphore closed".to_string())?;

    let id = SCRAPE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let label = format!("bn-verify-webview-{id}");
    let prefix = format!("__BN_VERIFY_HTML_{id}__:");
    let effective_timeout = Duration::from_millis(timeout_ms.unwrap_or(120_000).clamp(15_000, 300_000));

    let (tx, rx) = oneshot::channel::<String>();
    let collector = Arc::new(Mutex::new(ChunkCollector::new(tx)));
    let collector_for_title = Arc::clone(&collector);
    let collector_for_close = Arc::clone(&collector);
    let prefix_for_title = prefix.clone();

    // Polls after page load until Cloudflare/bot challenge markers disappear,
    // then streams documentElement.outerHTML back in chunks via document.title.
    let verify_extract_script = format!(
        r#"(function() {{
            if (window.__bnVerifyWatcherActive) return;
            window.__bnVerifyWatcherActive = true;
            var nonChallengeSince = 0;

            function isChallengePage() {{
                try {{
                    var title = (document.title || '').trim();
                    if (/^(just a moment|attention required|checking your browser|access denied|ddos-guard|please wait|verify you are human)/i.test(title)) {{
                        return true;
                    }}
                    if (
                        document.querySelector('#challenge-running, #challenge-stage, #cf-challenge-running, #turnstile-wrapper, .cf-browser-verification, #cf-wrapper, input[name="cf-turnstile-response"]') ||
                        document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], script[src*="challenge-platform"], script[src*="turnstile/v0/api.js"]')
                    ) {{
                        return true;
                    }}
                    var bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
                    if (bodyText.length < 1800 && /checking your browser before accessing|verify you are human|performing security verification|enable javascript and cookies to continue|ray id:/i.test(bodyText)) {{
                        return true;
                    }}
                }} catch (_) {{}}
                return false;
            }}

            function sendHtml() {{
                if (window.__bnVerifySent) return;
                window.__bnVerifySent = true;
                try {{
                    var html = document.documentElement ? document.documentElement.outerHTML : '';
                    if (html.length > 1500000) html = html.slice(0, 1500000);
                    var chunkSize = 12000;
                    var total = Math.max(1, Math.ceil(html.length / chunkSize));
                    var prefix = {prefix_json};
                    var idx = 0;
                    function pushNext() {{
                        if (idx >= total) return;
                        var part = html.slice(idx * chunkSize, (idx + 1) * chunkSize);
                        document.title = prefix + JSON.stringify({{ i: idx, n: total, d: part }});
                        idx += 1;
                        if (idx < total) setTimeout(pushNext, 12);
                    }}
                    pushNext();
                }} catch (_) {{}}
            }}

            function poll() {{
                if (window.__bnVerifySent) return;
                if (isChallengePage()) {{
                    nonChallengeSince = 0;
                    setTimeout(poll, 600);
                    return;
                }}
                var now = Date.now();
                if (!nonChallengeSince) {{
                    nonChallengeSince = now;
                }}
                var textLen = (document.body && document.body.innerText) ? document.body.innerText.trim().length : 0;
                if ((textLen >= 250 && (now - nonChallengeSince) >= 800) || (now - nonChallengeSince) >= 2500) {{
                    sendHtml();
                }} else {{
                    setTimeout(poll, 400);
                }}
            }}

            setTimeout(poll, 700);
        }})();"#,
        prefix_json = serde_json::to_string(&prefix).unwrap_or_else(|_| "\"__BN_VERIFY_HTML__:\"".to_string())
    );

    let script_for_load = verify_extract_script.clone();
    let window_title = format!("যাচাইকরণ — {host_display}");

    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed))
        .title(&window_title)
        .visible(true)
        .focused(true)
        .resizable(true)
        .center()
        .inner_size(620.0, 720.0)
        .additional_browser_args(SHARED_BROWSER_ARGS)
        .on_document_title_changed(move |_window, title| {
            if let Some(payload) = title.strip_prefix(&prefix_for_title) {
                if let Ok(chunk) = serde_json::from_str::<TitleChunk>(payload) {
                    if let Ok(mut guard) = collector_for_title.lock() {
                        guard.push(chunk);
                    }
                }
            }
        })
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let _ = window.eval(&script_for_load);
            }
        });

    let window = builder
        .build()
        .map_err(|e| format!("Failed to create verification webview: {e}"))?;

    // Ensure the verification window comes to the front even if the main window is maximized
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();

    // If user closes the verification window manually, drop the sender so we cancel immediately.
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
            if let Ok(mut guard) = collector_for_close.lock() {
                let _ = guard.sender.take();
            }
        }
    });

    let result = tokio::time::timeout(effective_timeout, rx).await;

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.destroy();
    } else {
        let _ = window.destroy();
    }

    match result {
        Ok(Ok(html)) if !html.trim().is_empty() => Ok(html),
        Ok(Ok(_)) => Err("Verification webview returned empty HTML".to_string()),
        Ok(Err(_)) => Err("Verification cancelled by user".to_string()),
        Err(_) => Err("Verification timed out".to_string()),
    }
}
