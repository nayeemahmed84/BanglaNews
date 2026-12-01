export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly recoverable: boolean;
  public readonly context?: Record<string, unknown>;
  public readonly cause?: Error;

  constructor(
    message: string,
    code: string,
    statusCode = 500,
    recoverable = true,
    context?: Record<string, unknown>,
    cause?: Error
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.recoverable = recoverable;
    this.context = context;
    this.cause = cause;
    const errorCtor = Error as ErrorConstructor & {
      captureStackTrace?: (target: object, ctor: unknown) => void;
    };
    errorCtor.captureStackTrace?.(this, AppError);
  }
}

export class NetworkError extends AppError {
  public readonly endpoint: string;

  constructor(message: string, endpoint: string, cause?: Error, statusCode = 503) {
    super(message, 'NETWORK_ERROR', statusCode, true, { endpoint }, cause);
    this.name = 'NetworkError';
    this.endpoint = endpoint;
  }
}

export class FeedParseError extends AppError {
  public readonly sourceId: string;

  constructor(message: string, sourceId: string, cause?: Error) {
    super(message, 'FEED_PARSE_ERROR', 422, true, { sourceId }, cause);
    this.name = 'FeedParseError';
    this.sourceId = sourceId;
  }
}

export class ScrapingError extends AppError {
  public readonly url: string;

  constructor(message: string, url: string, cause?: Error) {
    super(message, 'SCRAPING_ERROR', 502, true, { url }, cause);
    this.name = 'ScrapingError';
    this.url = url;
  }
}

export class DatabaseError extends AppError {
  public readonly operation: string;

  constructor(message: string, operation: string, cause?: Error) {
    super(message, 'DATABASE_ERROR', 500, false, { operation }, cause);
    this.name = 'DatabaseError';
    this.operation = operation;
  }
}

export class ValidationError extends AppError {
  public readonly field: string;

  constructor(message: string, field: string, cause?: Error) {
    super(message, 'VALIDATION_ERROR', 400, false, { field }, cause);
    this.name = 'ValidationError';
    this.field = field;
  }
}

export class OfflineError extends AppError {
  constructor(message: string) {
    super(message, 'OFFLINE_ERROR', 0, false);
    this.name = 'OfflineError';
  }
}

export class PermissionError extends AppError {
  public readonly permission: string;

  constructor(message: string, permission: string) {
    super(message, 'PERMISSION_ERROR', 403, false, { permission });
    this.name = 'PermissionError';
    this.permission = permission;
  }
}

export const isAppError = (error: unknown): error is AppError => error instanceof AppError;

export const isRecoverableError = (error: unknown): boolean => {
  if (isAppError(error)) return error.recoverable;
  if (error instanceof TypeError && error.message.toLowerCase().includes('fetch')) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  return false;
};
