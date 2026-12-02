import { RECHECK_MS } from "./auth/sessions";

/** Spread over this much so streams opened together (a floor at shift start) do not all reconnect at once. */
export const STREAM_JITTER_MS = 30_000;

/** How long one stream stays open: the session re-check interval plus up to 30 seconds of jitter. */
export const streamLifetimeMs = (random: () => number = Math.random): number =>
  RECHECK_MS + Math.floor(random() * STREAM_JITTER_MS);

/** A floor choice ends each of the session's streams after a random delay up to this long, so they do not all reconnect at once. */
export const FLOOR_SWITCH_SPREAD_MS = 15_000;

/**
 * Ends a stream so the browser reconnects and the new request is authorized afresh: after `lifetimeMs` (a session
 * that expired, was re-checked out or signed out elsewhere, or a role that changed), and shortly after the session's
 * floor changes (another org can give someone another role), spread by `floorDelay` over 15 seconds. `watchFloor`
 * watches only that session's floor (onSessionFloorChange), so another session's choice never ends this stream.
 * `end` runs at most once. Returns what stops the timers and the floor watch.
 */
export function endStreamWhen(
  end: () => void,
  opts: {
    lifetimeMs: number;
    watchFloor: ((fn: () => void) => () => void) | null;
    floorDelay?: () => number;
  },
): () => void {
  const floorDelay = opts.floorDelay ?? (() => Math.floor(Math.random() * FLOOR_SWITCH_SPREAD_MS));
  let ended = false;
  const endOnce = () => {
    if (ended) return;
    ended = true;
    end();
  };
  const lifetime = setTimeout(endOnce, opts.lifetimeMs);
  let floorTimer: ReturnType<typeof setTimeout> | null = null;
  let unwatch = () => {};
  if (opts.watchFloor) {
    unwatch = opts.watchFloor(() => {
      // One end is enough: later floor changes add nothing.
      unwatch();
      if (!floorTimer) floorTimer = setTimeout(endOnce, floorDelay());
    });
  }
  return () => {
    clearTimeout(lifetime);
    if (floorTimer) clearTimeout(floorTimer);
    unwatch();
  };
}
