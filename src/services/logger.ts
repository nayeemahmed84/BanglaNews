export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  context?: Record<string, unknown>;
  correlationId?: string;
  error?: SerializedError;
}

export interface ChildLogger {
  debug: (message: string, extra?: Record<string, unknown>) => void;
  info: (message: string, extra?: Record<string, unknown>) => void;
  warn: (message: string, extra?: Record<string, unknown>) => void;
  error: (message: string, extra?: Record<string, unknown>, error?: unknown) => void;
}

const SENSITIVE_KEY_PATTERN = /password|passwd|secret|token|authorization|cookie|api[-_]?key|email|phone|ssn/i;

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Redact email addresses
    return value.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function serializeError(error: unknown): SerializedError | undefined {
  if (!error) return undefined;
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  return {
    name: 'UnknownError',
    message: String(error),
  };
}

class Logger {
  private correlationId: string;
  private isDevelopment: boolean;
  private logBuffer: LogEntry[] = [];
  private readonly bufferSize = 200;

  constructor() {
    this.correlationId = this.generateCorrelationId();
    this.isDevelopment = Boolean(import.meta.env?.DEV);
  }

  generateCorrelationId(prefix = 'req'): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  setCorrelationId(id: string): void {
    this.correlationId = id;
  }

  getCorrelationId(): string {
    return this.correlationId;
  }

  format(entry: LogEntry): string {
    const base = {
      ...entry,
      service: 'banglanews',
      environment: import.meta.env?.MODE ?? 'development',
      version: import.meta.env?.VITE_APP_VERSION ?? '0.0.0',
    };
    return JSON.stringify(base);
  }

  private log(level: LogLevel, message: string, context?: Record<string, unknown>, error?: unknown): void {
    const sanitizedContext = context ? (sanitizeValue(context) as Record<string, unknown>) : undefined;
    const contextCorrelationId =
      typeof sanitizedContext?.correlationId === 'string' ? sanitizedContext.correlationId : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      context: sanitizedContext,
      correlationId: contextCorrelationId ?? this.correlationId,
      error: serializeError(error),
    };

    this.logBuffer.push(entry);
    if (this.logBuffer.length > this.bufferSize) {
      this.logBuffer.shift();
    }

    const isTest = import.meta.env?.MODE === 'test';
    if (isTest) return;

    if (this.isDevelopment) {
      const style =
        level === 'error'
          ? 'color: #ef4444; font-weight: bold'
          : level === 'warn'
            ? 'color: #f59e0b; font-weight: bold'
            : level === 'debug'
              ? 'color: #6b7280'
              : 'color: #3b82f6';
      console[level](`%c[${level.toUpperCase()}]`, style, message, sanitizedContext ?? '', error ?? '');
    } else if (level === 'warn' || level === 'error') {
      console[level](this.format(entry));
    }
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.log('debug', message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.log('info', message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.log('warn', message, context);
  }

  error(message: string, context?: Record<string, unknown>, error?: unknown): void {
    this.log('error', message, context, error);
  }

  createChildLogger(context: Record<string, unknown>): ChildLogger {
    return {
      debug: (msg, extra) => this.debug(msg, { ...context, ...extra }),
      info: (msg, extra) => this.info(msg, { ...context, ...extra }),
      warn: (msg, extra) => this.warn(msg, { ...context, ...extra }),
      error: (msg, extra, err) => this.error(msg, { ...context, ...extra }, err),
    };
  }

  getBuffer(): LogEntry[] {
    return [...this.logBuffer];
  }

  clearBuffer(): void {
    this.logBuffer = [];
  }
}

export const logger = new Logger();

export const createChildLogger = (context: Record<string, unknown>): ChildLogger =>
  logger.createChildLogger(context);
