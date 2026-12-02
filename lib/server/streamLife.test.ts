import { afterEach, describe, expect, it, vi } from "vitest";
import { RECHECK_MS } from "./auth/sessions";
import { FLOOR_SWITCH_SPREAD_MS, STREAM_JITTER_MS, endStreamWhen, streamLifetimeMs } from "./streamLife";
import { notifySessionFloor, onSessionFloorChange } from "./floor";

afterEach(() => vi.useRealTimers());

/** A stand-in for a floor watch: records watchers and fires them on demand. */
function floorWatch() {
  const watchers = new Set<() => void>();
  return {
    watchers,
    watch: (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; },
    change: () => { for (const fn of [...watchers]) fn(); },
  };
}

describe("streamLifetimeMs", () => {
  it("is the re-check interval plus up to 30 seconds of jitter", () => {
    expect(streamLifetimeMs(() => 0)).toBe(RECHECK_MS);
    expect(streamLifetimeMs(() => 0.5)).toBe(RECHECK_MS + STREAM_JITTER_MS / 2);
    expect(streamLifetimeMs(() => 0.999999)).toBeLessThan(RECHECK_MS + STREAM_JITTER_MS);
    expect(STREAM_JITTER_MS).toBe(30_000);
  });
});

describe("endStreamWhen", () => {
  it("ends the stream once its lifetime is up", () => {
    vi.useFakeTimers();
    const end = vi.fn();
    endStreamWhen(end, { lifetimeMs: 1000, watchFloor: null });
    vi.advanceTimersByTime(999);
    expect(end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("ends the stream when the live floor changes, instead of carrying on with the old identity", () => {
    vi.useFakeTimers();
    const end = vi.fn();
    const floor = floorWatch();
    endStreamWhen(end, { lifetimeMs: 1000, watchFloor: floor.watch });
    floor.change();
    vi.advanceTimersByTime(FLOOR_SWITCH_SPREAD_MS);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("ends after a random delay when the floor changes", () => {
    vi.useFakeTimers();
    const end = vi.fn();
    const floor = floorWatch();
    endStreamWhen(end, { lifetimeMs: 100_000, watchFloor: floor.watch, floorDelay: () => 9000 });
    floor.change();
    vi.advanceTimersByTime(8999);
    expect(end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(end).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(200_000);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("spreads the floor-switch end over 15 seconds by default", () => {
    expect(FLOOR_SWITCH_SPREAD_MS).toBe(15_000);
    vi.useFakeTimers();
    const end = vi.fn();
    const floor = floorWatch();
    endStreamWhen(end, { lifetimeMs: 100_000, watchFloor: floor.watch });
    floor.change();
    vi.advanceTimersByTime(FLOOR_SWITCH_SPREAD_MS);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("stop cancels a pending floor-switch end", () => {
    vi.useFakeTimers();
    const end = vi.fn();
    const floor = floorWatch();
    const stop = endStreamWhen(end, { lifetimeMs: 100_000, watchFloor: floor.watch, floorDelay: () => 9000 });
    floor.change();
    stop();
    vi.advanceTimersByTime(200_000);
    expect(end).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the timer and the floor watch when the stream closes first", () => {
    vi.useFakeTimers();
    const end = vi.fn();
    const floor = floorWatch();
    const stop = endStreamWhen(end, { lifetimeMs: 1000, watchFloor: floor.watch });
    stop();
    expect(floor.watchers.size).toBe(0);
    floor.change();
    vi.advanceTimersByTime(5000);
    expect(end).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("endStreamWhen on a session's floor", () => {
  it("ends only the streams of the session that chose another floor", () => {
    vi.useFakeTimers();
    const endA = vi.fn(), endA2 = vi.fn(), endB = vi.fn();
    const watch = (sid: string) => (fn: () => void) => onSessionFloorChange(sid, fn);
    const stops = [
      endStreamWhen(endA, { lifetimeMs: 100_000, watchFloor: watch("sid-a") }),
      endStreamWhen(endA2, { lifetimeMs: 100_000, watchFloor: watch("sid-a") }),
      endStreamWhen(endB, { lifetimeMs: 100_000, watchFloor: watch("sid-b") }),
    ];
    notifySessionFloor("sid-a");
    vi.advanceTimersByTime(FLOOR_SWITCH_SPREAD_MS);
    expect(endA).toHaveBeenCalledTimes(1);
    expect(endA2).toHaveBeenCalledTimes(1);
    expect(endB).not.toHaveBeenCalled();
    for (const stop of stops) stop();
    notifySessionFloor("sid-b");
    vi.advanceTimersByTime(FLOOR_SWITCH_SPREAD_MS);
    expect(endB).not.toHaveBeenCalled();
  });
});
