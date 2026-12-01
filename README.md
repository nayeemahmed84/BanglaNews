# বাংলার খবর (BanglaNews)

![CI](https://github.com/banglanews/banglanews/actions/workflows/ci.yml/badge.svg)
![Release](https://github.com/banglanews/banglanews/actions/workflows/release.yml/badge.svg)
![CodeQL](https://github.com/banglanews/banglanews/actions/workflows/codeql.yml/badge.svg)

**বাংলার খবর (BanglaNews)** is a Bengali-first news aggregator built with React, TypeScript, Vite, and Tauri. It aggregates RSS feeds and headlines from major Bangladeshi and Bengali news outlets into a fast, keyboard-accessible, offline-first PWA & desktop reading experience.

## Features

- **Multi-source Bengali news aggregation** with bounded concurrent fetching, cancellation support, partial-failure reporting, and automatic RSS/Atom feed discovery.
- **Robust multi-strategy news scraper** designed to work reliably across Bangladeshi and international news portals:
  - **Resilient HTTP & proxy layer** (`src/services/scraperHttp.js`): Uses Tauri's native HTTP client with retry and `User-Agent` rotation on desktop, and falls back to validated concurrent proxy racing with automatic health cooldown, charset-aware decoding, and bot-challenge/error-page filtering.
  - **Fault-tolerant RSS & homepage scraping** (`src/services/newsService.js`): Sanitizes malformed XML (BOM, bare `&`, missing namespaces) with lenient HTML fallback, and scrapes homepages via JSON-LD `ItemList`, Next.js `__NEXT_DATA__`, and cleaned DOM headline extraction.
  - **Scored full-article extraction** (`src/services/articleScraper.js`): Evaluates Mozilla Readability, site-specific & hostname-matched selectors (25+ Bangla and global portals), JSON-LD `articleBody`, embedded SPA state (`__NEXT_DATA__` / Quintype `story-elements`), and a link-density heuristic container extractor — plus automatic AMP (`<link rel="amphtml">`) fallback, lazy-image hydration, and relative URL resolution.
  - **Resilient image extraction** (`src/services/imageScraper.js`): Extracts lead images from OpenGraph/Twitter meta tags, JSON-LD, `<picture>`/`srcset`, and lazy-loaded attributes with bounded LRU SQLite caching.
- **Full-article reader** with synchronous DOMPurify HTML sanitization, revision history, adjustable font size, and offline saving (SQLite).
- **Smart categorization & clustering** across Politics, Sports, Entertainment, Business, Technology, Health, World, Lifestyle, and General, plus truthful multi-source coverage badges.
- **Phonetic Bangla search** powered by the locally bundled Avro Phonetic library (no external CDN scripts).
- **Daily Digest & Photo Share Cards** with native Web Share API, clipboard fallback, print support, and PNG card export (`html2canvas`).
- **Reading statistics & activity heatmap** persisted independently of the live feed cache, with legacy migration and corruption recovery.
- **Versioned backup & restore (v2)** for settings, sources, reading history, bookmarks, followed topics, view preferences, and offline articles with pre-write validation and atomic rollback.
- **Privacy-respecting weather widget** defaulting to Dhaka with explicit opt-in/opt-out geolocation consent.
- **Keyboard navigation** (`J`/`K`, `O`/`Enter`, `B`, `R`, `←`/`→`, `?`, `Esc`) and accessible modal focus management.

## Prerequisites

- **Node.js** 18+ and **npm**
- For **Tauri desktop builds** only:
  - [Rust toolchain](https://rustup.rs/) (`rustc`, `cargo`)
  - Platform webview/build dependencies per the [Tauri v2 prerequisites guide](https://v2.tauri.app/start/prerequisites/)

## Getting Started

```bash
# Install dependencies
npm install

# Start the web development server (http://localhost:5173)
npm run dev
```

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Run Vite dev server for browser development |
| `npm run build` | Build production web bundle into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run lint` | Run ESLint across first-party source files |
| `npm test` | Run the Vitest unit and component test suite |
| `npm run tauri dev` | Launch the Tauri desktop app in development mode |
| `npm run tauri build` | Package a production Tauri desktop binary/installer |

## Data, Privacy & Security

- **Local-first SQLite storage:** All persisted app data — preferences (`app_settings`, view mode, font size, weather consent), reading history, bookmarks, followed topics, saved offline articles, and bounded feed/image/summary caches — is stored locally in a shared SQLite schema. On Tauri desktop builds, SQLite is stored in `banglanews.db` inside the app data directory via `@tauri-apps/plugin-sql`. On browser builds, SQLite runs locally via WebAssembly (`sql.js`) and persists its exported database image in a single browser IndexedDB object store (`BanglaNews_SQLite`). Database rows stay local and are never sent to remote feeds or proxies.
- **Backups:** Exported v2 JSON backups read directly from SQLite and include user-owned data and saved offline articles while excluding rebuildable feed, image, and summary caches. Restore validates the entire payload first and applies changes in a single SQLite transaction. Remote article images remain URLs and require network access.
- **Geolocation:** The weather widget defaults to Dhaka and never requests device location unless you explicitly opt in via the location button. Only your consent preference is persisted in SQLite, not your coordinates.
- **Sanitization & CSP:** All scraped and cached article HTML (including revision history) is sanitized synchronously with DOMPurify before rendering. Desktop builds enforce an explicit Content Security Policy in `src-tauri/tauri.conf.json` and narrowed filesystem/SQL permissions in `src-tauri/capabilities/default.json` (documented in `src-tauri/SECURITY.md`).

## Troubleshooting

- **Feeds fail to load in browser mode:** Public CORS proxies may rate-limit requests. Running via `npm run tauri dev` uses Tauri's native HTTP client (`@tauri-apps/plugin-http`) directly without relying on CORS proxies.
- **Stale feed, image, or summary cache:** Open **Settings → Data** to clear cached feed data or image/summary caches independently without removing preferences, bookmarks, reading history, or saved offline articles.
- **Corrupted reading history:** Open **Statistics** and use the built-in reset/recovery prompt to reinitialize history cleanly.
