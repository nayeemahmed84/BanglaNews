/**
 * Structured database error so callers and startup UI can distinguish
 * initialization, query, transaction, and persistence failures without
 * leaking row data.
 */
export class DatabaseError extends Error {
    constructor(message, { code = 'DB_ERROR', cause = null } = {}) {
        super(message);
        this.name = 'DatabaseError';
        this.code = code;
        if (cause !== null) {
            this.cause = cause;
        }
    }
}
