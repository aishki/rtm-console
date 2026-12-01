import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// No Genesys here: org, simulator and demo runtimes are fakes (__setRuntimeFactoryForTests), tokens
// are whatever each test says, and pushBatch is a spy.
vi.mock("./push", () => ({ pushBatch: vi.fn() }));
vi.mock("./tokenStore", () => ({ genesysToken: vi.fn() }));

import { createEngine } from "@/lib/engine/engine";
import type { ReplayEvent } from "@/lib/csv/parse";
import type { OrgId } from "@/lib/orgs";
import { pushBatch } from "./push";
import { genesysToken } from "./tokenStore";
import {
  type Batch, type DemoRuntime, type Runtime, __setRuntimeFactoryForTests, connectedOrgs, dropPrivateFloors, exitReplay,
  hasPrivateFloor, orgFloors, orgRuntime, privateFloor, runningOrgRuntimes, runtimeForFloor, startConnectedOrgs, startOrg, startReplay,
  sweepPrivateFloors,
} from "./runtime";
import { onSessionFloorChange } from "./floor";

type Fake = Runtime & { stopped: boolean; emit(batch: Batch): void; label: string };

function fake(label: string, genesysOrg?: OrgId): Fake {
  const listeners = new Set<(b: Batch) => void>();
  const engine = createEngine({}, {});
  const rt: Fake = {
    kind: "live", engine, feed: { kind: genesysOrg ? "gencloud" : "sim", subscribe: () => () => {} }, label, stopped: false,
    ...(genesysOrg && { genesysOrg }),
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    publish() {}, pendingNudge: () => null, nudgeOf: () => undefined, restartFeed() {},
    stop() { rt.stopped = true; listeners.clear(); },
    emit(batch) { for (const fn of listeners) fn(batch); },
  };
  return rt;
}

let made: Fake[] = [];
/** The org each simulator was seeded from, and each demo's warm-up callback, in creation order. */
let simSeeds: (OrgId | undefined)[] = [];
let demoWarmed: (() => void)[] = [];
const madeFor = (label: string) => made.filter(r => r.label === label);
const withTokens = (...orgs: OrgId[]) => vi.mocked(genesysToken).mockImplementation(org => (org && orgs.includes(org) ? "token" : undefined));
const batch: Batch = { toasts: [], nudges: [{ n: 1, agentId: "u-ann", agent: "Lee, Ann", team: "Team Alpha", first: "Ann", body: "Back to the queue, please." }] };
const replayEvents: ReplayEvent[] = [{ agent: "Lee, Ann - AG10001", state: "avail", team: "Team Alpha", abs: 0, t: 8 * 3600 }];

beforeEach(() => {
  vi.useFakeTimers();
  made = [];
  simSeeds = [];
  demoWarmed = [];
  vi.mocked(pushBatch).mockClear();
  withTokens();
  __setRuntimeFactoryForTests({
    gencloud: org => { const rt = fake(org, org); made.push(rt); return rt; },
    sim: org => { simSeeds.push(org); const rt = fake("sim"); made.push(rt); return rt; },
    demo: warmed => { demoWarmed.push(warmed); const rt = Object.assign(fake("demo"), { demo: { cueAgent: null, warming: false } }) as Fake & DemoRuntime; made.push(rt); return rt; },
  });
});

afterEach(() => {
  __setRuntimeFactoryForTests(null);
  vi.useRealTimers();
});

describe("connected orgs", () => {
  it("are the orgs with a Genesys token, in ORGS order", () => {
    withTokens("specialty", "commercial");
    expect(connectedOrgs()).toEqual(["commercial", "specialty"]);
  });

  it("list every connected org's floor, null until it has started", () => {
    withTokens("commercial", "gbd");
    const rt = startOrg("gbd");
    expect(orgFloors()).toEqual([{ org: "commercial", floor: null }, { org: "gbd", floor: rt.engine.S }]);
  });
});

describe("startConnectedOrgs", () => {
  it("starts only the orgs with a token, one after another, the next once the previous has a roster", async () => {
    withTokens("commercial", "specialty");
    const done = startConnectedOrgs();
    await vi.advanceTimersByTimeAsync(0);
    expect(made.map(r => r.label)).toEqual(["commercial"]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.map(r => r.label)).toEqual(["commercial"]);

    orgRuntime("commercial")!.engine.S.rosterRev++;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made.map(r => r.label)).toEqual(["commercial", "specialty"]);
    await done;
    expect(orgRuntime("gbd")).toBeUndefined();
  });

  it("starts the next org after the time-out when the previous never reports a roster", async () => {
    withTokens("commercial", "gbd");
    const done = startConnectedOrgs({ rosterTimeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(made.map(r => r.label)).toEqual(["commercial"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(made.map(r => r.label)).toEqual(["commercial", "gbd"]);
    await done;
  });

  it("waits for a roster newer than the one the floor started from (a saved one does not count)", async () => {
    withTokens("commercial", "gbd");
    __setRuntimeFactoryForTests({ gencloud: org => { const rt = fake(org, org); rt.engine.S.rosterRev = 2; made.push(rt); return rt; } });
    const done = startConnectedOrgs({ rosterTimeoutMs: 10_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(made.map(r => r.label)).toEqual(["commercial"]);
    orgRuntime("commercial")!.engine.S.rosterRev++;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made.map(r => r.label)).toEqual(["commercial", "gbd"]);
    await done;
  });

  it("carries on with the next org when one fails to start, and says which", async () => {
    withTokens("gbd", "specialty");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    __setRuntimeFactoryForTests({ gencloud: org => { if (org === "gbd") throw new Error("no route to host"); const rt = fake(org, org); made.push(rt); return rt; } });
    await startConnectedOrgs();
    expect(made.map(r => r.label)).toEqual(["specialty"]);
    expect(orgRuntime("gbd")).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("gbd"), expect.stringContaining("no route to host"));
    error.mockRestore();
  });

  it("starts nothing without a token", async () => {
    await startConnectedOrgs();
    expect(made).toEqual([]);
  });
});

describe("startOrg", () => {
  it("is idempotent", () => {
    const rt = startOrg("gbd");
    expect(startOrg("gbd")).toBe(rt);
    expect(orgRuntime("gbd")).toBe(rt);
    expect(madeFor("gbd")).toHaveLength(1);
  });

  it("sends each batch to desktop alerts, logged, whatever floor is on screen", () => {
    const rt = startOrg("specialty");
    (rt as Fake).emit(batch);
    expect(pushBatch).toHaveBeenCalledWith(rt.engine.S, batch, true);
  });
});

describe("private floors", () => {
  it("are one per session and kind, reused while they run", () => {
    const a = privateFloor("sid-a", "sim"), b = privateFloor("sid-b", "sim");
    expect(a).not.toBe(b);
    expect(privateFloor("sid-a", "sim")).toBe(a);
    expect(privateFloor("sid-a", "demo")).not.toBe(a);
    expect(hasPrivateFloor("sid-a", "sim")).toBe(true);
    expect(hasPrivateFloor("sid-c", "sim")).toBe(false);
  });

  it("are capped at four: a fifth stops the oldest", () => {
    const floors = ["s1", "s2", "s3", "s4"].map(sid => privateFloor(sid, "sim") as Fake);
    privateFloor("s5", "demo");
    expect(floors[0].stopped).toBe(true);
    expect(hasPrivateFloor("s1", "sim")).toBe(false);
    expect(floors.slice(1).every(f => !f.stopped)).toBe(true);
    expect(hasPrivateFloor("s5", "demo")).toBe(true);
  });

  it("are stopped when the session drops them", () => {
    const sim = privateFloor("sid-a", "sim") as Fake, demo = privateFloor("sid-a", "demo") as Fake, other = privateFloor("sid-b", "sim") as Fake;
    dropPrivateFloors("sid-a");
    expect(sim.stopped && demo.stopped).toBe(true);
    expect(other.stopped).toBe(false);
    expect(hasPrivateFloor("sid-a", "sim") || hasPrivateFloor("sid-a", "demo")).toBe(false);
  });

  it("tell the session's streams when they are dropped, and only if one ran", () => {
    const a = vi.fn(), b = vi.fn();
    const offA = onSessionFloorChange("sid-a", a), offB = onSessionFloorChange("sid-b", b);
    dropPrivateFloors("sid-a");
    expect(a).not.toHaveBeenCalled();
    privateFloor("sid-a", "sim");
    dropPrivateFloors("sid-a");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    offA(); offB();
  });

  it("seed the simulator's names from the org the session gives, else the sample", () => {
    privateFloor("sid-a", "sim", "gbd");
    privateFloor("sid-b", "sim");
    expect(simSeeds).toEqual(["gbd", undefined]);
  });

  it("tell only their own session's streams when the demo has warmed", () => {
    const a = vi.fn(), b = vi.fn();
    const offA = onSessionFloorChange("sid-a", a), offB = onSessionFloorChange("sid-b", b);
    privateFloor("sid-a", "demo");
    privateFloor("sid-b", "sim");
    demoWarmed[0]();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    offA(); offB();
  });

  it("tell the session whose floor the cap stopped, so its stream reconnects", () => {
    const s1 = vi.fn(), s2 = vi.fn();
    const off1 = onSessionFloorChange("s1", s1), off2 = onSessionFloorChange("s2", s2);
    for (const sid of ["s1", "s2", "s3", "s4", "s5"]) privateFloor(sid, "sim");
    expect(s1).toHaveBeenCalledTimes(1);
    expect(s2).not.toHaveBeenCalled();
    off1(); off2();
  });

  it("are stopped when their session has ended (the purge)", async () => {
    const a = privateFloor("sid-a", "sim") as Fake, b = privateFloor("sid-b", "demo") as Fake, b2 = privateFloor("sid-b", "sim") as Fake;
    await sweepPrivateFloors(async sid => sid === "sid-a");
    expect(a.stopped).toBe(false);
    expect(b.stopped && b2.stopped).toBe(true);
    expect(hasPrivateFloor("sid-b", "demo") || hasPrivateFloor("sid-b", "sim")).toBe(false);
    expect(hasPrivateFloor("sid-a", "sim")).toBe(true);
  });

  it("never send desktop alerts", () => {
    const sim = privateFloor("sid-a", "sim") as Fake, demo = privateFloor("sid-a", "demo") as Fake;
    sim.emit(batch);
    demo.emit(batch);
    expect(pushBatch).not.toHaveBeenCalled();
  });
});

describe("runningOrgRuntimes", () => {
  it("is every org floor running, also one whose token has since gone, never a private floor", () => {
    withTokens("gbd");
    const commercial = startOrg("commercial");
    const gbd = startOrg("gbd");
    privateFloor("sid-a", "sim");
    expect(runningOrgRuntimes()).toEqual([commercial, gbd]);
  });
});

describe("runtimeForFloor", () => {
  it("is the session's replay, then its private floor, then the org's floor, else null", () => {
    expect(runtimeForFloor("sid-a", "gbd")).toBeNull();
    expect(runtimeForFloor("sid-a", "sim")).toBeNull();

    const gbd = startOrg("gbd");
    expect(runtimeForFloor("sid-a", "gbd")).toBe(gbd);
    expect(runtimeForFloor("sid-a", "commercial")).toBeNull();

    const sim = privateFloor("sid-a", "sim");
    expect(runtimeForFloor("sid-a", "sim")).toBe(sim);
    expect(runtimeForFloor("sid-b", "sim")).toBeNull();
    expect(runtimeForFloor("sid-a", "demo")).toBeNull();

    const replay = startReplay("sid-a", replayEvents);
    expect(runtimeForFloor("sid-a", "sim")).toBe(replay);
    expect(runtimeForFloor("sid-a", "gbd")).toBe(replay);
    exitReplay("sid-a");
    expect(runtimeForFloor("sid-a", "gbd")).toBe(gbd);
  });
});

describe("a replay wins over the chosen floor", () => {
  it("whichever org or private floor the session switches to, until the replay is exited", () => {
    const gbd = startOrg("gbd");
    const specialty = startOrg("specialty");
    privateFloor("sid-a", "sim");
    const replay = startReplay("sid-a", replayEvents);
    for (const floor of ["gbd", "specialty", "commercial", "sim", "demo"] as const) expect(runtimeForFloor("sid-a", floor)).toBe(replay);
    // Another session is not affected.
    expect(runtimeForFloor("sid-b", "specialty")).toBe(specialty);
    exitReplay("sid-a");
    expect(runtimeForFloor("sid-a", "specialty")).toBe(specialty);
    expect(runtimeForFloor("sid-a", "gbd")).toBe(gbd);
  });
});
