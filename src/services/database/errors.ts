export interface DatabaseErrorOptions {
    code?: string;
    cause?: unknown;
}

/**
 * Structured database error so callers and startup UI can distinguish
 * initialization, query, transaction, and persistence failures without
 * leaking row data.
 */
export class DatabaseError extends Error {
    code: string;

    constructor(message: string, { code = 'DB_ERROR', cause = null }: DatabaseErrorOptions = {}) {
        super(message);
        this.name = 'DatabaseError';
        this.code = code;
        if (cause !== null) {
            this.cause = cause;
        }
    }
}
