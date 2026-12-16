import { RECHECK_MS } from "./auth/sessions";

/** Spread over this much so streams opened together (a floor at shift start) are not all re-checked at once. */
export const STREAM_JITTER_MS = 30_000;

/** How long until a stream's next re-check: the session re-check interval plus up to 30 seconds of jitter. */
export const recheckDelayMs = (random: () => number = Math.random): number =>
  RECHECK_MS + Math.floor(random() * STREAM_JITTER_MS);

/** A floor choice ends each of the session's streams after a random delay up to this long, so they do not all reconnect at once. */
export const FLOOR_SWITCH_SPREAD_MS = 15_000;

/**
 * Ends a stream so the browser reconnects and the new request is authorized afresh: when a re-check, made every
 * `recheckMs`, says it is no longer `stillValid` or cannot be made (a session that expired or was signed out
 * elsewhere, a role that changed), and shortly after the session's floor changes (another org can give someone another role), spread by `floorDelay` over 15 seconds. `watchFloor`
 * watches only that session's floor (onSessionFloorChange), so another session's choice never ends this stream.
 * `end` runs at most once. Returns what stops the timers and the floor watch.
 */
export function endStreamWhen(
  end: () => void,
  opts: {
    recheckMs: () => number;
    stillValid: () => Promise<boolean>;
    watchFloor: ((fn: () => void) => () => void) | null;
    floorDelay?: () => number;
  },
): () => void {
  const floorDelay = opts.floorDelay ?? (() => Math.floor(Math.random() * FLOOR_SWITCH_SPREAD_MS));
  let ended = false, stopped = false;
  const endOnce = () => {
    if (ended || stopped) return;
    ended = true;
    end();
  };
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => { timer = setTimeout(() => void check(), opts.recheckMs()); };
  const check = async () => {
    const ok = await opts.stillValid().catch(() => false);
    if (ended || stopped) return;
    if (ok) schedule(); else endOnce();
  };
  schedule();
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
    stopped = true;
    clearTimeout(timer);
    if (floorTimer) clearTimeout(floorTimer);
    unwatch();
  };
}
