import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@/lib/db/schema";
import { GIVE_UP_AFTER, MAX_RETRY_MS, postgresStore } from "./postgres";

// When failed writes are tried again, on a database that only answers "ok" or fails.

describe("the write queue's retries", () => {
  let tries: number[];
  let failWith: unknown;
  let logs: string[];
  let start: number;
  const db = {
    transaction: () => ({
      execute: async () => {
        tries.push((Date.now() - start) / 1000);
        if (failWith) throw failWith;
      },
    }),
  } as unknown as Kysely<DB>;
  const open = () => postgresStore(db, { log: m => logs.push(m) });
  const outage = () => Object.assign(new Error("the disk is full"), { code: "53100" });

  beforeEach(() => {
    vi.useFakeTimers();
    start = Date.now();
    tries = []; logs = []; failWith = undefined;
  });
  afterEach(() => { vi.useRealTimers(); });

  it("waits twice as long after each failure, up to five minutes, and never drops the write", async () => {
    failWith = outage();
    const store = open();
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(1_300_000);
    expect(MAX_RETRY_MS).toBe(300_000);
    expect(tries).toEqual([0, 5, 15, 35, 75, 155, 315, 615, 915, 1215]);
    expect(logs).toHaveLength(tries.length);
    expect(logs[0]).toContain("trying again in 5s");
    expect(logs.at(-1)).toContain("trying again in 300s");
    failWith = undefined;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(tries).toHaveLength(11);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(tries).toHaveLength(11); // written, so nothing is left to try
  });

  it("does not try a failed write sooner because new writes arrive", async () => {
    failWith = outage();
    const store = open();
    store.eventsCleared(new Date());
    for (let s = 0; s < 34; s++) {
      await vi.advanceTimersByTimeAsync(1000);
      store.eventsCleared(new Date());
    }
    expect(tries).toEqual([0, 5, 15]);
  });

  it("keeps the wait when a write arrives while one is failing", async () => {
    let fail!: (e: unknown) => void;
    let calls = 0;
    const slow = { transaction: () => ({ execute: () => { calls++; return new Promise((_, no) => { fail = no; }); } }) } as unknown as Kysely<DB>;
    const store = postgresStore(slow, { log: m => logs.push(m) });
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(0);
    store.eventsCleared(new Date()); // due at once, while the first is still being written
    fail(outage());
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
  });

  it("writes everything waiting, in one go, once the database is back, and starts again from the short wait", async () => {
    failWith = outage();
    const store = open();
    store.eventsCleared(new Date());
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(16_000); // tried at 0, 5 and 15
    failWith = undefined;
    await vi.advanceTimersByTimeAsync(19_000); // 35: both are written
    expect(tries).toEqual([0, 5, 15, 35, 35]);
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(0); // no wait left over
    expect(tries).toHaveLength(6);
    failWith = outage();
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(5000);
    expect(tries.slice(6)).toEqual([35, 40]);
  });

  it("still tries at once when asked to flush, as a sign-out does", async () => {
    failWith = outage();
    const store = open();
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(16_000);
    failWith = undefined;
    await store.flush();
    expect(tries).toEqual([0, 5, 15, 16]);
  });

  it("drops a write that can never succeed after a few tries, then goes on without a wait", async () => {
    failWith = Object.assign(new Error("bad data"), { code: "22P02" });
    const store = open();
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(tries).toHaveLength(GIVE_UP_AFTER);
    expect(logs.at(-1)).toContain("was dropped");
    failWith = undefined;
    store.eventsCleared(new Date());
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toHaveLength(GIVE_UP_AFTER + 1);
  });
});
