import { RECHECK_MS } from "./auth/sessions";

/** Spread over this much so streams opened together (a floor at shift start) do not all reconnect at once. */
export const STREAM_JITTER_MS = 30_000;

/** How long one stream stays open: the session re-check interval plus up to 30 seconds of jitter. */
export const streamLifetimeMs = (random: () => number = Math.random): number =>
  RECHECK_MS + Math.floor(random() * STREAM_JITTER_MS);

/**
 * Ends a stream so the browser reconnects and the new request is authorized afresh: after `lifetimeMs` (a session
 * that expired, was re-checked out or signed out elsewhere, or a role that changed), and when the live floor changes
 * (an org or data source switch can change who someone is on it). Returns what stops both.
 */
export function endStreamWhen(
  end: () => void,
  opts: { lifetimeMs: number; watchFloor: ((fn: () => void) => () => void) | null },
): () => void {
  const timer = setTimeout(end, opts.lifetimeMs);
  const unwatch = opts.watchFloor ? opts.watchFloor(end) : () => {};
  return () => {
    clearTimeout(timer);
    unwatch();
  };
}
