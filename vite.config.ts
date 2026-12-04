import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { visualizer } from 'rollup-plugin-visualizer';
import path from 'node:path';
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    ...(process.env.ANALYZE
      ? [
          visualizer({
            filename: 'dist/stats.html',
            open: false,
            gzipSize: true,
            brotliSize: true,
          }),
        ]
      : []),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon-32x32.png', 'placeholder-news.jpg', 'icon.png'],
      manifest: {
        name: 'বাংলার খবর - BanglaNews',
        short_name: 'BanglaNews',
        description: 'বাংলা খবরের সমাধান - Bengali news aggregator',
        theme_color: '#006a4e',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'portrait-primary',
        scope: '/',
        start_url: '/',
        lang: 'bn-BD',
        dir: 'ltr',
        icons: [
          { src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
        categories: ['news', 'utilities'],
        shortcuts: [
          { name: 'Daily Digest', short_name: 'Digest', url: '/#digest' },
          { name: 'Offline Articles', short_name: 'Offline', url: '/#offline' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,json}'],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/api/') ||
              url.hostname.includes('news.google.com') ||
              url.hostname.includes('rss') ||
              url.hostname.includes('feed'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cache',
              expiration: { maxEntries: 100, maxAgeSeconds: 60 * 60 * 24 },
              networkTimeoutSeconds: 10,
            },
          },
          {
            urlPattern: ({ url }) => /\.(?:png|jpg|jpeg|webp|avif|gif|svg)$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'image-cache',
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 3 },
            },
          },
          {
            urlPattern: ({ url }) => url.origin === self.location.origin && url.pathname !== '/',
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'page-cache',
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 * 24 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
    {
      name: 'copy-locales',
      writeBundle() {
        const locales = ['bn', 'en'];
        for (const lng of locales) {
          const srcFile = path.resolve(import.meta.dirname, `src/i18n/locales/${lng}.json`);
          if (!existsSync(srcFile)) continue;
          const destDir = path.resolve(import.meta.dirname, `dist/locales/${lng}`);
          mkdirSync(destDir, { recursive: true });
          copyFileSync(srcFile, path.join(destDir, 'common.json'));
        }
      },
    },
  ],
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    reportCompressedSize: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('\\react\\') || id.includes('\\react-dom\\')) {
            return 'vendor-react';
          }
          if (id.includes('lucide-react') || id.includes('framer-motion')) {
            return 'vendor-ui';
          }
          if (id.includes('recharts')) {
            return 'vendor-charts';
          }
          if (id.includes('i18next')) {
            return 'vendor-i18n';
          }
          if (id.includes('zustand')) {
            return 'vendor-state';
          }
          if (id.includes('@sentry/react')) {
            return 'vendor-sentry';
          }
          if (id.includes('date-fns')) {
            return 'vendor-date';
          }
          if (id.includes('dompurify') || id.includes('@mozilla/readability')) {
            return 'vendor-content';
          }
          if (id.includes('sql.js')) {
            return 'vendor-sql';
          }
          if (id.includes('@tauri-apps/')) {
            return 'vendor-tauri';
          }
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@services': path.resolve(import.meta.dirname, 'src/services'),
      '@utils': path.resolve(import.meta.dirname, 'src/utils'),
      '@components': path.resolve(import.meta.dirname, 'src/components'),
      '@db': path.resolve(import.meta.dirname, 'src/services/database'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      exclude: [
        '**/*.test.*',
        '**/testHelpers.*',
        '**/migrations/**',
        'src/vendor/**',
        'src/main.tsx',
        'src/vite-env.d.ts',
        'src/types/**',
      ],
    },
  },
});
