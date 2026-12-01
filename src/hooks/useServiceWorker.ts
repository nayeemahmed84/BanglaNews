import { useEffect } from 'react';
import { logger } from '../services/logger';

const dispatchCustomEvent = (name: string, detail?: unknown): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
};

export const onSWUpdateAvailable = (callback: () => void): (() => void) => {
  window.addEventListener('sw-update-available', callback);
  return () => window.removeEventListener('sw-update-available', callback);
};

export const onNewsUpdated = (callback: () => void): (() => void) => {
  window.addEventListener('news-updated', callback);
  return () => window.removeEventListener('news-updated', callback);
};

export const useServiceWorker = (): void => {
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator) ||
      import.meta.env?.MODE === 'test'
    ) {
      return;
    }

    // Never run a PWA service worker inside the Tauri desktop WebView.
    // If an older build registered one, unregister it and clear stale caches
    // so new Tauri builds always serve fresh embedded assets.
    if (window.__TAURI_INTERNALS__) {
      void navigator.serviceWorker
        .getRegistrations()
        .then(async (registrations) => {
          if (registrations.length === 0) return;
          const hadController = Boolean(navigator.serviceWorker.controller);
          await Promise.all(registrations.map((reg) => reg.unregister()));
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((key) => caches.delete(key)));
          }
          if (hadController) {
            window.location.reload();
          }
        })
        .catch(() => {});
      return;
    }

    const handleMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string } | null;
      if (!data) return;
      if (data.type === 'NEWS_UPDATED') {
        dispatchCustomEvent('news-updated');
      }
      if (data.type === 'SW_UPDATED') {
        window.location.reload();
      }
    };

    const registerSW = async () => {
      try {
        const registration = await navigator.serviceWorker.register('/sw.js');

        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              logger.info('Service Worker update available');
              dispatchCustomEvent('sw-update-available');
            }
          });
        });

        navigator.serviceWorker.addEventListener('message', handleMessage);
      } catch (error) {
        logger.warn('Service Worker registration skipped or failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    void registerSW();

    return () => {
      navigator.serviceWorker?.removeEventListener('message', handleMessage);
    };
  }, []);
};
