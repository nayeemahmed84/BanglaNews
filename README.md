# বাংলার খবর (BanglaNews)

![CI](https://github.com/banglanews/banglanews/actions/workflows/ci.yml/badge.svg)
![Release](https://github.com/banglanews/banglanews/actions/workflows/release.yml/badge.svg)
![CodeQL](https://github.com/banglanews/banglanews/actions/workflows/codeql.yml/badge.svg)

**বাংলার খবর (BanglaNews)** is a fast, modern, Bengali-first news reader that works both in your **web browser (PWA)** and as a **native desktop app (Tauri)**. It collects news from major Bangladeshi and Bengali portals, groups similar stories together, cleans articles for distraction-free reading, works offline using a local SQLite database, and lets you export 1080p JPG photo cards for social media.

This guide is written in **simple, everyday English** so anyone — even if you are new to React, TypeScript, or Tauri — can install, understand, and customize the code.

---

## Table of Contents

1. [Key Features](#key-features)
2. [Tech Stack](#tech-stack)
3. [How to Install & Run](#how-to-install--run)
4. [Available Commands](#available-commands)
5. [Project Hierarchy (Folder & File Guide)](#project-hierarchy-folder--file-guide)
6. [How It Works (Step-by-Step)](#how-it-works-step-by-step)
7. [How to Edit & Customize the Code](#how-to-edit--customize-the-code)
8. [Keyboard Shortcuts](#keyboard-shortcuts)
9. [Data, Privacy & Security](#data-privacy--security)
10. [Troubleshooting](#troubleshooting)

---

## Key Features

- **Multi-Source Bengali News Feed:** Fetches RSS/Atom feeds and homepages from Bangladeshi and international Bangla news portals with automatic feed discovery and retry logic.
- **Smart Story Clustering:** Automatically groups articles about the same event from different newspapers into one card, showing how many sources covered the story, with a one-click **"সব পঠিত করুন" (Mark all read)** button.
- **Unread & Read Sections:** Keeps unread news at the top and already-read news below, both sorted newest-first.
- **Clean Full-Article Reader:** Strips ads and clutter, sanitizes HTML safely with DOMPurify, supports adjustable font sizes, tracks article revisions, and lets you save articles for offline reading.
- **Photo Card Studio (1080p JPG):** Create social-media-ready news photo cards in **1920 × 1080 (16:9)**, **1080 × 1080 (1:1)**, **1080 × 1350 (4:5)**, or **1080 × 1920 (9:16)** JPG format with 4 built-in templates.
- **Daily Digest & Reading Statistics:** View a printable/shareable daily summary and track your reading habits with charts and an activity heatmap.
- **Fast Full-Text Search (FTS5):** Press `/` to search across cached and saved articles instantly.
- **Local-First SQLite Database:** Works identically in the browser (via WebAssembly `sql.js`) and on desktop (via Rust + SQLite), with full v2 JSON backup & restore and OPML feed import/export.
- **Responsive & Edge-to-Edge UI:** Adapts smoothly from wide desktop monitors to tablets and phones, with Light and Dark themes.

---

## Tech Stack

Here is what powers BanglaNews and what each tool does:

| Layer | Technology | What It Does (In Simple Terms) |
| --- | --- | --- |
| **UI Framework** | **React 19** + **TypeScript 7** | Builds the user interface out of reusable components with strict type safety. |
| **Build Tool** | **Vite 8** + **vite-plugin-pwa** | Starts the dev server in milliseconds, bundles the app, and adds offline PWA support. |
| **Desktop Wrapper** | **Tauri v2** (Rust) | Turns the web app into a lightweight native Windows/macOS/Linux app with native HTTP, filesystem, dialog, shell, WebView scraping, and SQLite access. |
| **Database** | **SQLite** (unified `sqlx` 0.9 pool in Rust / `sql.js` WASM in browser) | Stores articles, bookmarks, reading history, offline saves, and settings locally on your device. |
| **State & i18n** | **Zustand**, **i18next**, **react-i18next** | Manages app state and Bangla/English UI translations. |
| **Scraping & Parsing** | **@mozilla/readability**, native DOM/XML parser, **DOMPurify** | Parses RSS/Atom feeds, extracts clean article text with a self-learning cleaner, and strips unsafe HTML/scripts. |
| **UI, Performance & Export** | **Lucide React**, **@tanstack/react-virtual**, Web Worker clustering, native Canvas 2D | Renders icons, virtualizes large feeds, offloads clustering to a Web Worker, draws lightweight SVG charts, and exports Photo Cards as 1080p JPG images with crisp Bangla ligatures. |
| **Testing & Quality** | **Vitest 5**, **Testing Library**, **Biome**, **Husky** | Runs automated unit/component tests, lints and formats TypeScript/TSX rapidly, and checks code quality before commits. |
| **Observability** | **@sentry/react**, **web-vitals** | Optional error tracking and runtime performance telemetry. |

---

## How to Install & Run

### 1. Prerequisites

- **For Web Browser Mode (easiest):**
  - Install **Node.js 18 or newer** (which includes `npm`) from [nodejs.org](https://nodejs.org/).
- **For Desktop App Mode (Tauri) — optional:**
  - Install **Rust** (`rustc` and `cargo`) from [rustup.rs](https://rustup.rs/).
  - Follow the OS-specific prerequisites in the [Tauri v2 Prerequisites Guide](https://v2.tauri.app/start/prerequisites/) (on Windows, you need Microsoft C++ Build Tools and WebView2, which is already built into Windows 10/11).

### 2. Download & Install Dependencies

Open a terminal (PowerShell, Command Prompt, or bash) inside the project folder and run:

```bash
# Install all JavaScript/TypeScript packages
npm install
```

### 3. Run in Web Browser Mode

```bash
# Start the local development server
npm run dev
```

Open **http://localhost:5173** in your browser. Any changes you make to files in `src/` will refresh automatically!

### 4. Run as a Desktop App (Tauri)

```bash
# Start the Tauri desktop app in development mode
npm run tauri dev
```

On Windows, you can also double-click `dev.bat` or build installers using `build-tauri.bat` / `build-x64-portable.bat`.

### 5. Build for Production

```bash
# Build the web app into the dist/ folder
npm run build

# Build the native desktop app and installer (.msi / .exe / .dmg / .AppImage)
npm run tauri build
```

---

## Available Commands

| Command | What It Does |
| --- | --- |
| `npm run dev` | Starts the Vite web dev server at `http://localhost:5173`. |
| `npm run build` | Compiles TypeScript and builds the production web bundle into `dist/`. |
| `npm run preview` | Serves the built `dist/` folder locally so you can test the production build. |
| `npm run typecheck` | Runs TypeScript (`tsc --noEmit`) to check for type errors without building. |
| `npm run lint` | Runs **Biome** (`biome lint .`) to check the TypeScript/TSX codebase for lint issues. |
| `npm run lint:fix` | Runs Biome with `--write` to auto-fix lint issues. |
| `npm run format` | Formats the codebase with Biome (`biome format --write .`). |
| `npm test` | Runs all unit and component tests using Vitest. |
| `npm run test:coverage` | Runs tests and generates a code coverage report. |
| `npm run check-bundle` | Checks that the production JS/CSS bundle sizes stay within budget. |
| `npm run release` | Runs the release helper script (`scripts/release.mjs`). |
| `npm run tauri dev` | Launches the Tauri desktop app with hot-reloading. |
| `npm run tauri build` | Builds the production desktop app and OS installers. |

---

## Project Hierarchy (Folder & File Guide)

Here is how the project is organized so you always know where to look:

```text
BanglaNews/
├── index.html                      # Main HTML entry page loaded by Vite
├── package.json                    # Project dependencies and npm scripts
├── vite.config.ts                  # Vite & PWA build configuration
├── tsconfig.json                   # TypeScript compiler settings
├── biome.json                      # Biome linter & formatter configuration
├── dev.bat / build-tauri.bat / build-x64-portable.bat  # Windows helper scripts
├── scripts/                        # Build-version bumping, bundle budget & release scripts
│
├── public/                         # Static files served as-is
│   ├── icon.png                    # App logo used in UI and Photo Cards
│   ├── placeholder-news.jpg        # Fallback image when an article has no photo
│   └── locales/                    # Static translation JSON files (bn / en)
│
├── src/                            # All frontend React + TypeScript code
│   ├── main.tsx                    # App startup entry point (mounts React)
│   ├── index.css                   # Global theme variables, colors, and container layout
│   ├── App.tsx                     # Main app coordinator (feed loading, clustering, sections, modals)
│   ├── App.css                     # Main page layout, masonry grid, and section styles
│   │
│   ├── components/                 # Visual UI building blocks (each has a .tsx + .css file)
│   │   ├── Header.tsx              # Top navigation bar (logo, search, weather, theme, stats, settings)
│   │   ├── FilterBar.tsx           # Category pills (All, Saved, Offline, Politics, Sports, etc.)
│   │   ├── TrendingBar.tsx         # Trending Bangla keywords bar
│   │   ├── NewsTicker.tsx          # Scrolling breaking-news ticker
│   │   ├── NewsCard.tsx            # Single article card
│   │   ├── StoryCluster.tsx        # Grouped multi-source card with "Mark all read" button
│   │   ├── VirtualizedFeedGrid.tsx # Row-virtualized feed grid (@tanstack/react-virtual)
│   │   ├── NewsModal.tsx           # Full-article reader modal (clean HTML, offline save, revisions)
│   │   ├── ShareCard.tsx           # Photo Card Studio (4 templates, native Canvas 2D JPG export)
│   │   ├── DailyDigest.tsx         # Daily summary modal (print & share)
│   │   ├── SearchModal.tsx         # Full-text search modal (press `/`)
│   │   ├── Settings.tsx            # Settings modal (sources, appearance, backup/restore, OPML)
│   │   ├── StatsModal.tsx          # Reading statistics, SVG donut chart & activity heatmap
│   │   ├── TopicManager.tsx        # Follow/unfollow custom topics ("আপনার জন্য")
│   │   ├── WeatherWidget.tsx       # Weather badge (defaults to Dhaka, opt-in geolocation)
│   │   ├── UpdateBanner.tsx        # In-app update notification banner
│   │   ├── KeyboardShortcuts.tsx   # Keyboard shortcuts help modal (press `?`)
│   │   └── ...                     # ErrorBoundary, ErrorNotifications, OfflineIndicator, etc.
│   │
│   ├── services/                   # Business logic, networking, and storage
│   │   ├── newsService.ts          # Default news sources, RSS/Atom & homepage feed fetching
│   │   ├── scraperHttp.ts          # HTTP client (Tauri native HTTP on desktop, CORS proxies on web)
│   │   ├── articleScraper.ts       # Full-article extractor (Readability + 25+ site selectors + AMP)
│   │   ├── imageScraper.ts         # Lead image extractor (OpenGraph, JSON-LD, srcset)
│   │   ├── readingHistory.ts       # Reading history tracking & stats calculation
│   │   ├── search.ts               # Full-text search service (FTS5 on desktop, JS fallback on web)
│   │   ├── backupService.ts        # Versioned v2 JSON backup & restore
│   │   ├── offlineStorage.ts       # Save & retrieve articles for offline reading
│   │   └── database/               # Unified cross-platform SQLite layer
│   │       ├── index.ts            # Picks Tauri SQLite or browser sql.js automatically
│   │       ├── tauriSqlAdapter.ts  # Connects frontend to Rust SQLite commands
│   │       ├── sqlJsAdapter.ts     # Runs SQLite in browser via WebAssembly + IndexedDB
│   │       ├── migrations/         # Numbered SQL schema migration files (001..009)
│   │       └── repositories/       # Clean functions for each table (articles, bookmarks, etc.)
│   │
│   ├── utils/                      # Pure helper functions (easy to read & test)
│   │   ├── storyClustering.ts      # Groups similar Bangla stories from different sources
│   │   ├── feedSections.ts         # Splits feed into Unread (top) and Read (bottom)
│   │   ├── photoCardUtils.ts       # Photo Card templates, aspect ratios, headline sizing, image inlining
│   │   ├── photoCardRenderer.ts    # Deterministic HTML5 Canvas 2D Photo Card renderer
│   │   ├── downloadBlob.ts         # Browser/desktop Blob file download helper
│   │   ├── articleCleaner.ts       # Multi-signal self-learning article cleaner
│   │   ├── sanitizeHtml.ts         # DOMPurify wrapper to keep rendered HTML safe
│   │   ├── categories.ts           # Category definitions and keyword classification
│   │   ├── dateUtils.ts            # Bangla relative timestamps ("১৬ মিনিট আগে") & date parsing
│   │   └── opmlUtils.ts            # Import/export RSS source lists in OPML format
│   │
│   ├── workers/                    # Web Workers
│   │   └── clusteringWorker.ts     # Offloads large-feed story clustering off the main thread
│   │
│   ├── i18n/                       # Localization setup and translation files (bn.json / en.json)
│   ├── hooks/                      # Custom React hooks (useClusteredNews, useAutoUpdater, etc.)
│   ├── store/                      # Zustand store & synchronous startup hydration
│   └── types/                      # Shared TypeScript interfaces (NewsArticle, AppSettings, etc.)
│
└── src-tauri/                      # Rust desktop backend (Tauri v2)
    ├── Cargo.toml                  # Rust dependencies (tauri, sqlx, tokio, plugins)
    ├── tauri.conf.json             # Window title/size, CSP security policy, bundler config
    ├── capabilities/default.json   # Allowed desktop permissions (HTTP, FS, Dialog, Shell)
    ├── SECURITY.md                 # Desktop security & permission notes
    └── src/
        ├── main.rs                 # Desktop binary entry point
        ├── lib.rs                  # Registers Tauri plugins & custom Rust commands
        ├── db.rs / db_pool.rs      # Unified native SQLite sqlx pool management
        ├── db_commands.rs          # Rust commands callable from JS (`db_init`, `db_execute`, etc.)
        ├── migrations.rs           # Rust-side SQLite migrations
        ├── search.rs               # Native SQLite FTS5 full-text search commands
        ├── webview_scraper.rs      # Native WebView article scraper for JS-rendered sites
        └── updater.rs              # Desktop app update checker
```

---

## How It Works (Step-by-Step)

```mermaid
flowchart LR
    A["News Sources (RSS / Websites)"] --> B["scraperHttp.ts (Tauri HTTP or CORS Proxy)"]
    B --> C["newsService.ts (Parse & Normalize)"]
    C --> D["SQLite Cache (articlesRepository)"]
    D --> E["storyClustering.ts (Group Similar Stories)"]
    E --> F["feedSections.ts (Unread Top / Read Bottom)"]
    F --> G["React UI (NewsCard & StoryCluster)"]
    G --> H["NewsModal (articleScraper + DOMPurify)"]
    H --> I["ShareCard Studio (1920x1080 JPG)"]
```

1. **Fetching News (`scraperHttp.ts` + `newsService.ts`):**
   - On **desktop (Tauri)**, requests go directly through Rust's native HTTP client (`@tauri-apps/plugin-http`), bypassing browser CORS limits.
   - On **web browsers**, requests race through public CORS proxies with automatic health cooldowns if a proxy is slow or down.
   - Feeds are parsed from RSS/Atom XML (with automatic cleanup for broken XML) or scraped directly from portal homepages.

2. **Local SQLite Storage (`src/services/database/`):**
   - Every article, bookmark, reading-history record, offline save, and user setting is stored in SQLite using the exact same tables and migrations on both platforms:
     - **Desktop:** Stored in `banglanews.db` inside your OS app-data folder via Rust SQLite.
     - **Browser:** Stored in WebAssembly SQLite (`sql.js`) and saved to browser IndexedDB (`BanglaNews_SQLite`).
   - Old, unreferenced feed cache rows outside your configured retention window are pruned automatically in the background while keeping your bookmarks, offline saves, and reading history safe.

3. **Clustering & Unread/Read Sections (`storyClustering.ts` + `clusteringWorker.ts` + `feedSections.ts`):**
   - Articles from different newspapers covering the same event are grouped into a single `StoryCluster` card, with large feeds processed in a dedicated Web Worker (`clusteringWorker.ts`) so the UI stays responsive.
   - `partitionAndSortFeedEntries` puts unread cards in the **অপঠিত সংবাদ (Unread)** section and fully-read cards in **পঠিত সংবাদ (Read)**, rendered through `VirtualizedFeedGrid.tsx` (`@tanstack/react-virtual`).
   - Clicking **"সব পঠিত করুন"** optimistically updates the UI immediately and persists all articles in the group to SQLite in one transaction.

4. **Reading Full Articles (`articleScraper.ts` + `NewsModal.tsx`):**
   - When you click a card, `articleScraper.ts` fetches the full web page and runs multiple extraction strategies (Mozilla Readability, 25+ site-specific selectors, JSON-LD, Next.js data, AMP fallback, and desktop WebView scraping).
   - `articleCleaner.ts` removes boilerplate/ads and `sanitizeHtml.ts` (DOMPurify) strips any dangerous scripts before displaying the article.

5. **Photo Card Studio (`ShareCard.tsx` + `photoCardRenderer.ts` + `photoCardUtils.ts`):**
   - Remote article images are first converted to CORS-safe local `data:` URLs so the canvas is never tainted.
   - Cards are rendered deterministically with a native HTML5 Canvas 2D renderer (`photoCardRenderer.ts`) so Bangla conjuncts and ligatures render cleanly at exact pixel dimensions, and exported via `downloadBlob.ts` as high-quality **JPG** (`1920 × 1080` default 16:9, plus `1080 × 1080`, `1080 × 1350`, and `1080 × 1920`).

---

## How to Edit & Customize the Code

You don't need to understand every file to make useful changes. Here are the most common edits:

### 1. Add or Remove Default News Sources
- Open `src/services/newsService.ts`.
- Look for the default sources list (`DEFAULT_SOURCES` / source definitions).
- Add a new entry with `id`, `name`, `url` (RSS feed or website URL), `category`, and `color`.
- Users can also add/remove sources directly inside the app via **Settings → Sources** without touching code.

### 2. Change Theme Colors, Fonts, or Layout Spacing
- Open `src/index.css`.
- Edit the CSS variables inside `:root` (Light Mode) and `[data-theme='dark']` (Dark Mode):
  ```css
  :root {
    --primary: #ed1c24;       /* Main accent red */
    --background: #f8fafc;    /* Page background */
    --surface: #ffffff;       /* Card background */
    --text-main: #0f172a;     /* Main text color */
    --radius: 12px;           /* Card corner roundness */
  }
  ```
- To adjust the edge-to-edge padding or card grid column width, edit `.container` in `src/index.css` and `.news-grid` in `src/App.css`.

### 3. Customize Photo Card Templates or Sizes
- **Aspect ratios & resolutions:** Edit `ASPECT_RATIOS` in `src/utils/photoCardUtils.ts` (export size is `width * 2` × `height * 2`, e.g., `960 × 540` exports as `1920 × 1080 px`).
- **Canvas drawing & templates:** Edit `src/utils/photoCardRenderer.ts`.
- **Studio UI & JPG export controls:** Edit `src/components/ShareCard.tsx` and `src/components/ShareCard.css`.

### 4. Edit Bangla or English UI Text
- Open `src/i18n/locales/bn.json` (Bangla) or `src/i18n/locales/en.json` (English).
- Change any text value while keeping the key name the same.

### 5. Allow a New Desktop Permission (Tauri)
- If you add a new Tauri plugin or command (for example, file open or notifications), you must allow it in `src-tauri/capabilities/default.json` and restart `npm run tauri dev`.
- If you add a new external API domain, also add it to `connect-src` in `src-tauri/tauri.conf.json`.

### 6. Verify Your Changes
After editing code, always run these quick checks:
```bash
npm run typecheck   # Checks for TypeScript mistakes
npm run lint        # Checks code quality with Biome
npm test            # Runs all unit & component tests
npm run build       # Verifies the production build succeeds
```

---

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `/` | Open Full-Text Search |
| `J` / `K` | Move to next / previous article |
| `O` or `Enter` | Open focused article |
| `B` | Bookmark / unbookmark focused article |
| `R` | Refresh news feed |
| `←` / `→` | Previous / next article while reader modal is open |
| `?` | Show keyboard shortcuts help |
| `Esc` | Close active modal |

---

## Data, Privacy & Security

- **100% Local Storage:** Your bookmarks, reading history, offline articles, and preferences live strictly in your local SQLite database and are never uploaded to any server.
- **Safe HTML Rendering:** All scraped article HTML is cleaned synchronously with DOMPurify before rendering.
- **Opt-In Location:** The weather widget defaults to Dhaka and never asks for your device location unless you explicitly click the location toggle.
- **Tauri Security:** Desktop builds enforce a strict Content Security Policy in `src-tauri/tauri.conf.json` and minimal permissions in `src-tauri/capabilities/default.json` (see `src-tauri/SECURITY.md` for details).

---

## Troubleshooting

- **Feeds don't load in web browser mode:**
  Public CORS proxies sometimes rate-limit browser requests. Run `npm run tauri dev` to use Tauri's direct native HTTP client instead.
- **Tauri error: `Found version mismatched Tauri packages`:**
  The Rust crate versions in `src-tauri/Cargo.lock` and the `@tauri-apps/*` npm packages in `package.json` must share the same major/minor version. Update both to match and verify with `npx tauri info`:
  ```bash
  cargo update --manifest-path src-tauri/Cargo.toml
  npm install
  npx tauri info
  ```
- **Windows ARM64 build fails with `failed to find tool "clang"` (e.g. while compiling `ring`):**
  Make sure the Visual Studio Build Tools LLVM ARM64 `bin` folder is on your `PATH`, or run `build-tauri.bat` which configures it automatically.
- **Tauri error: `Command plugin:dialog|message not allowed by ACL`:**
  Make sure `"dialog:allow-message"` is listed in `src-tauri/capabilities/default.json`, then restart `npm run tauri dev` or rebuild.
- **Tauri build fails with `couldn't find file .../libsqlite3-sys-.../out/bindgen.rs`:**
  Your Cargo cache for `libsqlite3-sys` is stale (often happens if `CARGO_TARGET_DIR` points inside `%TEMP%`). Fix it by running:
  ```bash
  cargo clean --manifest-path src-tauri/Cargo.toml -p libsqlite3-sys
  cargo clean --manifest-path src-tauri/Cargo.toml --release -p libsqlite3-sys
  npm run tauri build
  ```
- **Stale news or broken images:**
  Open **Settings → Data** inside the app to clear only the feed/image cache without losing your bookmarks, reading history, or saved offline articles.
- **Corrupted reading history:**
  Open **Statistics** and use the built-in reset/recovery prompt to reinitialize reading history cleanly.
