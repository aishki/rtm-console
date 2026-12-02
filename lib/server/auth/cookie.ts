// Edge-safe: proxy.ts imports this, so nothing here may pull in node-only modules.

export const SESSION_COOKIE = "rtm_session";
/** Seconds. One shift; fixed, not sliding. */
export const SESSION_MAX_AGE = 12 * 60 * 60;

/** True when the value has the shape of a session cookie: 32 bytes as base64url, no padding. */
export const looksLikeSession = (value: string | undefined): value is string => !!value && /^[A-Za-z0-9_-]{43}$/.test(value);

/**
 * The session cookie's attributes, for setting and for clearing it (a clear must match). Always Secure outside
 * development and test; there, Secure only when the request came over HTTPS (directly or via our reverse proxy).
 */
export function sessionCookieOptions(appEnv: string, req: Request) {
  const local = appEnv === "development" || appEnv === "test";
  const https = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return { path: "/", httpOnly: true, sameSite: "lax" as const, secure: !local || https };
}
