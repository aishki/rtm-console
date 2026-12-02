// In-memory rate limits for sign-in, counted as the old password wall counted wrong guesses: per key and in total.
// The key comes partly from X-Forwarded-For, which a caller can set to anything, so the global count is what holds
// against someone rotating it.

const ALL = "*";
type Count = { n: number; until: number };

export interface Limiter {
  /** Seconds until `key` may try again, or 0 when it may try now. */
  wait(key: string, now?: number): number;
  /** Count one attempt for `key` (and for the total). */
  hit(key: string, now?: number): void;
  /** Forget `key`'s count; the total runs out on its own. */
  clear(key: string): void;
}

/** At most `max` attempts per key and `globalMax` in total per window, the window starting at a key's first attempt. */
export function limiter(max: number, globalMax: number, windowMs: number): Limiter & { reset(): void } {
  const counts = new Map<string, Count>();
  const waitFor = (key: string, limit: number, now: number): number => {
    const c = counts.get(key);
    return c && c.until > now && c.n >= limit ? Math.ceil((c.until - now) / 1000) : 0;
  };
  return {
    wait: (key, now = Date.now()) => Math.max(waitFor(key, max, now), waitFor(ALL, globalMax, now)),
    hit(key, now = Date.now()) {
      for (const k of [key, ALL]) {
        const c = counts.get(k);
        if (!c || c.until <= now) counts.set(k, { n: 1, until: now + windowMs });
        else c.n++;
      }
    },
    clear(key) { counts.delete(key); },
    reset() { counts.clear(); },
  };
}

/**
 * The client's address: the right-most X-Forwarded-For entry, which our own reverse proxy appended (the ones to its
 * left are whatever the caller sent). Without a proxy the whole header is the caller's; the global counts cover that.
 */
export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "local";
}
