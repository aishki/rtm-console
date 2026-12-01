// Edge-safe: proxy.ts imports this, so nothing here may pull in node-only modules.

export const SESSION_COOKIE = "rtm_session";
/** Seconds. One shift; fixed, not sliding. */
export const SESSION_MAX_AGE = 12 * 60 * 60;

/** True when the value has the shape of a session cookie: 32 bytes as base64url, no padding. */
export const looksLikeSession = (value: string | undefined): value is string => !!value && /^[A-Za-z0-9_-]{43}$/.test(value);
