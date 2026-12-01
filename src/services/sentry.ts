import * as Sentry from '@sentry/react';

let sentryInitialized = false;

export const initSentry = (): void => {
  if (sentryInitialized) return;
  const dsn = import.meta.env?.VITE_SENTRY_DSN as string | undefined;
  if (import.meta.env?.PROD && dsn) {
    Sentry.init({
      dsn,
      environment: import.meta.env.MODE,
      release: (import.meta.env.VITE_APP_VERSION as string | undefined) ?? '0.0.0',
      integrations: [Sentry.browserTracingIntegration()],
      tracesSampleRate: 0.1,
      beforeSend(event) {
        const errorValue = event.exception?.values?.[0]?.value ?? '';
        if (
          errorValue.includes('ResizeObserver loop limit exceeded') ||
          errorValue.includes('ResizeObserver loop completed with undelivered notifications')
        ) {
          return null;
        }
        return event;
      },
    });
    sentryInitialized = true;
  }
};

export const captureException = (error: unknown, context?: Record<string, unknown>): void => {
  if (!sentryInitialized) return;
  Sentry.captureException(error, { extra: context });
};

export const captureMessage = (
  message: string,
  level: Sentry.SeverityLevel = 'info',
  context?: Record<string, unknown>
): void => {
  if (!sentryInitialized) return;
  Sentry.captureMessage(message, { level, extra: context });
};

export const setUserContext = (userId: string): void => {
  if (!sentryInitialized) return;
  // Avoid sending PII (email/name); only anonymous ID
  Sentry.setUser({ id: userId });
};

export const clearUserContext = (): void => {
  if (!sentryInitialized) return;
  Sentry.setUser(null);
};

export const addBreadcrumb = (
  category: string,
  message: string,
  data?: Record<string, unknown>,
  level: Sentry.SeverityLevel = 'info'
): void => {
  if (!sentryInitialized) return;
  Sentry.addBreadcrumb({ category, message, data, level });
};
