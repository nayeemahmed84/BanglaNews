export const CURRENT_PAYLOAD_VERSION = 1;

/**
 * Serializes an application record's evolving JSON payload with an explicit
 * schema version tag so repositories can migrate/default fields safely
 * without depending on SQL column ordering.
 */
export function serializePayload(data, version = CURRENT_PAYLOAD_VERSION) {
    const payload =
        data && typeof data === 'object' && !Array.isArray(data)
            ? { _v: version, ...data }
            : { _v: version, value: data };
    return JSON.stringify(payload);
}

/**
 * Parses a versioned payload_json string. Throws if strict=true and JSON is invalid;
 * otherwise returns fallback.
 */
export function parsePayload(rawJson, { fallback = {}, strict = false } = {}) {
    if (typeof rawJson !== 'string' || rawJson.length === 0) {
        return fallback;
    }
    try {
        const parsed = JSON.parse(rawJson);
        if (parsed && typeof parsed === 'object') {
            return parsed;
        }
        return fallback;
    } catch (err) {
        if (strict) {
            throw err;
        }
        return fallback;
    }
}
