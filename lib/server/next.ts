/**
 * Where to go after signing in: a path on this site only. Parsed as a URL rather than checked by
 * prefix, because browsers drop tabs and newlines from URLs ("/\t/evil" becomes "//evil").
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || /[\u0000-\u001f\\]/.test(next)) return "/console";
  try {
    const u = new URL(next, "http://local.invalid");
    return u.origin === "http://local.invalid" ? u.pathname + u.search + u.hash : "/console";
  } catch { return "/console"; }
}
