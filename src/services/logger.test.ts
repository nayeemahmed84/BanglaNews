import { describe, it, expect, beforeEach } from 'vitest';
import { logger, createChildLogger } from './logger';

describe('Structured Logger', () => {
  beforeEach(() => {
    logger.clearBuffer();
  });

  it('records structured log entries with correlation IDs', () => {
    logger.setCorrelationId('corr-test-123');
    logger.info('Feed loaded', { count: 42 });

    const buffer = logger.getBuffer();
    expect(buffer).toHaveLength(1);
    expect(buffer[0].level).toBe('info');
    expect(buffer[0].message).toBe('Feed loaded');
    expect(buffer[0].correlationId).toBe('corr-test-123');
    expect(buffer[0].context).toEqual({ count: 42 });
    expect(buffer[0].timestamp).toBeTruthy();

    const formatted = JSON.parse(logger.format(buffer[0]));
    expect(formatted.service).toBe('banglanews');
    expect(formatted.correlationId).toBe('corr-test-123');
  });

  it('propagates child logger context and correlation ID', () => {
    const child = createChildLogger({ correlationId: 'fetch-abc', sourceId: 'prothom-alo' });
    child.warn('Slow response', { durationMs: 4500 });

    const [entry] = logger.getBuffer();
    expect(entry.correlationId).toBe('fetch-abc');
    expect(entry.context).toEqual({
      correlationId: 'fetch-abc',
      sourceId: 'prothom-alo',
      durationMs: 4500,
    });
  });

  it('redacts PII and sensitive keys from log context', () => {
    logger.info('User event', {
      email: 'user@example.com',
      apiKey: 'secret-token-123',
      note: 'Contact alice@domain.org for details',
    });

    const [entry] = logger.getBuffer();
    expect(entry.context?.email).toBe('[REDACTED]');
    expect(entry.context?.apiKey).toBe('[REDACTED]');
    expect(entry.context?.note).toBe('Contact [REDACTED_EMAIL] for details');
  });

  it('serializes Error objects cleanly', () => {
    const err = new Error('Network failure');
    logger.error('Request failed', { url: 'https://example.com' }, err);

    const [entry] = logger.getBuffer();
    expect(entry.error?.name).toBe('Error');
    expect(entry.error?.message).toBe('Network failure');
    expect(entry.error?.stack).toBeTruthy();
  });
});
