export interface RetryOptions {
  maxAttempts?: number;
  baseDelay?: number;
  maxDelay?: number;
  backoffMultiplier?: number;
  retryableStatuses?: number[];
  retryableErrors?: Array<ErrorConstructor | string>;
  onRetry?: (attempt: number, error: Error) => void;
  shouldRetry?: (error: Error) => boolean;
}

const DEFAULT_RETRYABLE_STATUSES = [408, 425, 429, 500, 502, 503, 504];
const DEFAULT_RETRYABLE_ERRORS: Array<ErrorConstructor | string> = [
  'NetworkError',
  'TimeoutError',
];

const defaultShouldRetry = (
  error: Error,
  retryableErrors: Array<ErrorConstructor | string>,
  retryableStatuses: number[]
): boolean => {
  if (error.name === 'AbortError') return false;
  const matchesName = retryableErrors.some((e) =>
    typeof e === 'string' ? error.name === e : error instanceof e
  );
  if (matchesName) return true;
  const statusCode = (error as Error & { statusCode?: number }).statusCode;
  if (typeof statusCode === 'number' && retryableStatuses.includes(statusCode)) {
    return true;
  }
  return false;
};

export const withRetry = async <T>(
  fn: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> => {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelay = options.baseDelay ?? 500;
  const maxDelay = options.maxDelay ?? 10000;
  const backoffMultiplier = options.backoffMultiplier ?? 2;
  const retryableStatuses = options.retryableStatuses ?? DEFAULT_RETRYABLE_STATUSES;
  const retryableErrors = options.retryableErrors ?? DEFAULT_RETRYABLE_ERRORS;
  const shouldRetry =
    options.shouldRetry ?? ((err) => defaultShouldRetry(err, retryableErrors, retryableStatuses));

  let lastError: Error = new Error('Retry failed');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (attempt === maxAttempts || !shouldRetry(lastError)) {
        throw lastError;
      }

      const delay = Math.min(baseDelay * Math.pow(backoffMultiplier, attempt - 1), maxDelay);
      const jitter = delay * 0.1 * Math.random();
      options.onRetry?.(attempt, lastError);
      await new Promise((resolve) => setTimeout(resolve, delay + jitter));
    }
  }

  throw lastError;
};

export const withRetryAsync = <T, Args extends unknown[]>(
  fn: (...args: Args) => Promise<T>,
  options: RetryOptions = {}
): ((...args: Args) => Promise<T>) => {
  return (...args: Args) => withRetry(() => fn(...args), options);
};
