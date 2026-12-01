export const CURRENT_PAYLOAD_VERSION = 1;

export interface ParsePayloadOptions<T extends Record<string, unknown> = Record<string, unknown>> {
    fallback?: T;
    strict?: boolean;
}

/**
 * Serializes an application record's evolving JSON payload with an explicit
 * schema version tag so repositories can migrate/default fields safely
 * without depending on SQL column ordering.
 */
export function serializePayload(data: unknown, version: number = CURRENT_PAYLOAD_VERSION): string {
    const payload =
        data && typeof data === 'object' && !Array.isArray(data)
            ? { _v: version, ...(data as Record<string, unknown>) }
            : { _v: version, value: data };
    return JSON.stringify(payload);
}

/**
 * Parses a versioned payload_json string. Throws if strict=true and JSON is invalid;
 * otherwise returns fallback.
 */
export function parsePayload<T extends Record<string, unknown> = Record<string, unknown>>(
    rawJson: string | null | undefined,
    { fallback = {} as T, strict = false }: ParsePayloadOptions<T> = {}
): T {
    if (typeof rawJson !== 'string' || rawJson.length === 0) {
        return fallback;
    }
    try {
        const parsed: unknown = JSON.parse(rawJson);
        if (parsed && typeof parsed === 'object') {
            return parsed as T;
        }
        return fallback;
    } catch (err) {
        if (strict) {
            throw err;
        }
        return fallback;
    }
}
