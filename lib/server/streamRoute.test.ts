import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InitMsg, StreamMsg, View } from "@/lib/types";
import type { Batch } from "./runtime";
import { simFloor } from "./streamHarness";

// GET /api/stream with authorize() faked: what it answers on each call is who the person is by then.
const m = vi.hoisted(() => ({ authorize: vi.fn(), jar: { get: () => undefined, delete: () => undefined } }));
vi.mock("next/headers", () => ({ cookies: async () => m.jar }));
vi.mock("@/lib/server/guard", () => ({ authorize: m.authorize }));

import { GET } from "@/app/api/stream/route";
import { recheckDelayMs } from "./streamLife";

const LONGEST = recheckDelayMs(() => 0.999999);

function floor() {
  const f = simFloor({ agents: 32, seconds: 600, seed: 5 });
  const subs = new Set<(b: Batch) => void>();
  const rt = Object.assign(f.rt, { subscribe: (fn: (b: Batch) => void) => { subs.add(fn); return () => { subs.delete(fn); }; } });
  return { rt, subs, second: () => { const b = f.second(); for (const fn of [...subs]) fn(b); } };
}
const ADMIN: View = { role: "admin", who: null };
const ctx = (rt: unknown, over: object = {}) => ({
  sid: "s1", me: { domainId: "AG10001", name: "Lee, Ann", role: "admin", who: null, org: "commercial" }, view: ADMIN, rt,
  floor: "commercial", orgs: [{ org: "commercial", role: "admin", who: null }], ...over,
});

/** Opens a stream and reads it as it comes, unless `read` is false (a browser that stopped reading). */
async function open(read = true) {
  const ac = new AbortController();
  const res = await GET(new Request("http://test/api/stream", { signal: ac.signal }));
  const got = { msgs: [] as StreamMsg[], ended: false, close: () => ac.abort() };
  if (read) void (async () => {
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { got.ended = true; return; }
      got.msgs.push(JSON.parse(new TextDecoder().decode(value).slice(6)) as StreamMsg);
    }
  })();
  await vi.advanceTimersByTimeAsync(0);
  return got;
}
const inits = (msgs: StreamMsg[]) => msgs.filter((x): x is InitMsg => x.type === "init").length;

beforeEach(() => { vi.useFakeTimers(); m.authorize.mockReset(); });
afterEach(() => vi.useRealTimers());

describe("GET /api/stream", () => {
  it("stays open past a re-check that finds nothing changed, without sending everything again", async () => {
    const f = floor();
    m.authorize.mockImplementation(async () => ctx(f.rt));
    const s = await open();
    await vi.advanceTimersByTimeAsync(LONGEST * 3);
    f.second();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.authorize.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(s.ended).toBe(false);
    expect([inits(s.msgs), s.msgs.at(-1)!.type]).toEqual([1, "tick"]);
    s.close();
    expect(f.subs.size).toBe(0);
  });

  it("re-checks with the cookies the stream was opened with", async () => {
    const f = floor();
    m.authorize.mockImplementation(async () => ctx(f.rt));
    const s = await open();
    await vi.advanceTimersByTimeAsync(LONGEST);
    expect(m.authorize.mock.calls.at(-1)).toEqual([m.jar]);
    s.close();
  });

  const changes: [string, (rt: unknown) => unknown][] = [
    ["the session has ended", () => Response.json({ error: "Not signed in." }, { status: 401 })],
    ["they have no floor any more", () => Response.json({ error: "No access" }, { status: 403 })],
    ["their role changed", rt => ctx(rt, { view: { role: "senior", who: null }, me: { domainId: "AG10001", name: "Lee, Ann", role: "senior", who: null, org: "commercial" } })],
    ["they were added to another org", rt => ctx(rt, { orgs: [{ org: "commercial", role: "admin", who: null }, { org: "gbd", role: "admin", who: null }] })],
    ["another floor is on (a replay started elsewhere)", () => ctx(floor().rt)],
  ];
  it.each(changes)("ends at the next re-check when %s", async (_, after) => {
    const f = floor();
    m.authorize.mockImplementationOnce(async () => ctx(f.rt)).mockImplementation(async () => after(f.rt));
    const s = await open();
    expect(s.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(LONGEST);
    expect(s.ended).toBe(true);
    expect(f.subs.size).toBe(0);
  });

  it("ends at the next re-check when the person's own view is someone else by now", async () => {
    const f = floor();
    const [a, b] = f.rt.engine.S.agents;
    m.authorize.mockImplementationOnce(async () => ctx(f.rt, { view: { role: "agent", who: a.uid } })).mockImplementation(async () => ctx(f.rt, { view: { role: "agent", who: b.uid } }));
    const s = await open();
    await vi.advanceTimersByTimeAsync(LONGEST);
    expect(s.ended).toBe(true);
  });

  it("drops a browser that stopped reading, so its messages do not pile up in memory", async () => {
    const f = floor();
    m.authorize.mockImplementation(async () => ctx(f.rt));
    await open(false);
    for (let i = 0; i < 120; i++) f.second();
    await vi.advanceTimersByTimeAsync(LONGEST);
    expect(f.subs.size).toBe(0);
  });
});
