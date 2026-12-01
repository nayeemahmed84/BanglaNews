import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';
import { logger } from '../services/logger';

function Thrower({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('Test render crash');
  }
  return <div>Safe Content</div>;
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    logger.clearBuffer();
  });

  it('renders children when no error occurs', () => {
    render(
      <ErrorBoundary>
        <Thrower shouldThrow={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText('Safe Content')).toBeTruthy();
  });

  it('catches render errors, logs them, and allows retry', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReset = vi.fn();

    render(
      <ErrorBoundary onReset={onReset}>
        <Thrower shouldThrow={true} />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Test render crash')).toBeTruthy();
    expect(logger.getBuffer().some((entry) => entry.level === 'error')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /আবার চেষ্টা করুন/ }));
    expect(onReset).toHaveBeenCalledTimes(1);

    consoleErrorSpy.mockRestore();
  });
});
