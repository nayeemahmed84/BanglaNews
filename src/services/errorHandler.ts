import { useState, useEffect } from 'react';
import { logger } from './logger';
import { captureException } from './sentry';
import { isAppError, AppError, NetworkError, DatabaseError } from '../utils/errors';
import { useStore } from '../store';

export interface ErrorNotification {
  id: string;
  message: string;
  type: 'error' | 'warning' | 'info';
  timestamp: number;
  dismissible: boolean;
  action?: { label: string; handler: () => void };
}

class ErrorHandler {
  private notifications: ErrorNotification[] = [];
  private listeners = new Set<(notifications: ErrorNotification[]) => void>();

  subscribe(listener: (notifications: ErrorNotification[]) => void): () => void {
    this.listeners.add(listener);
    listener([...this.notifications]);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = [...this.notifications];
    this.listeners.forEach((listener) => listener(snapshot));
  }

  handleError(error: unknown, context?: Record<string, unknown>): AppError {
    const appError = this.normalizeError(error);

    logger.error(appError.message, { ...context, code: appError.code }, appError);
    captureException(appError, { ...context, code: appError.code });

    if (appError.recoverable || import.meta.env?.DEV) {
      this.addNotification({
        message: appError.message,
        type: 'error',
        dismissible: true,
      });
    }

    this.handleSpecificError(appError);
    return appError;
  }

  private normalizeError(error: unknown): AppError {
    if (isAppError(error)) return error;

    if (error instanceof TypeError && error.message.toLowerCase().includes('fetch')) {
      return new NetworkError('নেটওয়ার্ক অনুরোধ ব্যর্থ হয়েছে', 'unknown', error);
    }

    if (error instanceof DOMException && error.name === 'AbortError') {
      return new AppError('Operation cancelled', 'ABORTED', 499, false);
    }

    if (error instanceof Error) {
      return new AppError(
        error.message,
        'UNKNOWN_ERROR',
        500,
        true,
        { originalName: error.name },
        error
      );
    }

    return new AppError(String(error), 'UNKNOWN_ERROR', 500, true);
  }

  private handleSpecificError(error: AppError): void {
    if (error instanceof DatabaseError && error.operation.includes('migration')) {
      this.addNotification({
        message: 'ডেটাবেস মাইগ্রেশন ব্যর্থ হয়েছে। কিছু ডেটা অনুপলব্ধ হতে পারে।',
        type: 'warning',
        dismissible: false,
      });
      return;
    }

    if (error.code === 'PERMISSION_ERROR' && error.context?.permission === 'notifications') {
      this.addNotification({
        message: 'নোটিফিকেশন অনুমতি প্রত্যাখ্যান করা হয়েছে।',
        type: 'info',
        dismissible: true,
      });
      return;
    }

    if (error.code === 'OFFLINE_ERROR') {
      useStore.getState().setStorageWriteError('অফলাইন মোডে রয়েছে');
    }
  }

  addNotification(notification: Omit<ErrorNotification, 'id' | 'timestamp'>): string {
    const id = `err-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.notifications = [
      ...this.notifications.slice(-49),
      { ...notification, id, timestamp: Date.now() },
    ];
    this.notify();
    return id;
  }

  dismissNotification(id: string): void {
    this.notifications = this.notifications.filter((n) => n.id !== id);
    this.notify();
  }

  clearNotifications(): void {
    this.notifications = [];
    this.notify();
  }

  getNotifications(): ErrorNotification[] {
    return [...this.notifications];
  }
}

export const errorHandler = new ErrorHandler();

export const useErrorNotifications = () => {
  const [notifications, setNotifications] = useState<ErrorNotification[]>(() =>
    errorHandler.getNotifications()
  );

  useEffect(() => {
    return errorHandler.subscribe(setNotifications);
  }, []);

  return {
    notifications,
    dismiss: (id: string) => errorHandler.dismissNotification(id),
    clear: () => errorHandler.clearNotifications(),
  };
};

if (typeof window !== 'undefined' && import.meta.env?.MODE !== 'test') {
  window.addEventListener('unhandledrejection', (event) => {
    errorHandler.handleError(event.reason, { type: 'unhandledrejection' });
  });

  window.addEventListener('error', (event) => {
    if (event.error) {
      errorHandler.handleError(event.error, {
        type: 'global',
        filename: event.filename,
        lineno: event.lineno,
      });
    }
  });
}
