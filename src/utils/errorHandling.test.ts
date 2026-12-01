import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  AppError,
  NetworkError,
  ValidationError,
  isAppError,
  isRecoverableError,
} from './errors';
import { withRetry } from './retry';
import { errorHandler } from '../services/errorHandler';
import {
  addToOfflineQueue,
  getQueuedOperationsCount,
  processOfflineQueue,
} from '../services/offlineQueue';
import { configureDatabase, resetDatabaseForTests } from '../services/database/index';

describe('Error handling & recovery suite', () => {
  beforeEach(() => {
    errorHandler.clearNotifications();
  });

  afterEach(async () => {
    await resetDatabaseForTests();
  });

  it('classifies custom errors and recoverability accurately', () => {
    const netErr = new NetworkError('Timeout', 'https://example.com');
    const valErr = new ValidationError('Invalid URL', 'url');

    expect(isAppError(netErr)).toBe(true);
    expect(isRecoverableError(netErr)).toBe(true);
    expect(isRecoverableError(valErr)).toBe(false);
    expect(netErr.code).toBe('NETWORK_ERROR');
  });

  it('retries retryable failures with backoff and succeeds', async () => {
    let attempts = 0;
    const onRetry = vi.fn();

    const result = await withRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new NetworkError('Temporary 503', 'https://example.com');
        }
        return 'ok';
      },
      { maxAttempts: 3, baseDelay: 5, onRetry }
    );

    expect(result).toBe('ok');
    expect(attempts).toBe(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('does not retry non-retryable errors', async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new ValidationError('Bad input', 'title');
        },
        { maxAttempts: 3, baseDelay: 5 }
      )
    ).rejects.toThrow('Bad input');

    expect(attempts).toBe(1);
  });

  it('normalizes errors and publishes dismissible notifications via errorHandler', () => {
    const appErr = errorHandler.handleError(new AppError('Failed to sync', 'SYNC_ERR', 500, true));
    expect(appErr.code).toBe('SYNC_ERR');

    const notifications = errorHandler.getNotifications();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toBe('Failed to sync');

    errorHandler.dismissNotification(notifications[0].id);
    expect(errorHandler.getNotifications()).toHaveLength(0);
  });

  it('queues mutations while offline and processes them when online', async () => {
    await resetDatabaseForTests();
    configureDatabase({ forceBackend: 'sqljs' });

    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    await addToOfflineQueue({ type: 'bookmark', payload: 'article-queued-1' });
    expect(await getQueuedOperationsCount()).toBe(1);

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    const result = await processOfflineQueue();
    expect(result.processed).toBe(1);
    expect(result.failed).toBe(0);
    expect(await getQueuedOperationsCount()).toBe(0);
  });
});
