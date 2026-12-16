import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { teamLines } from "@/lib/feed/teamLines";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as shared from "./tickShared";
import { createEngine } from "@/lib/engine/engine";
import type { Team, View } from "@/lib/types";
import type { Runtime } from "./runtime";
import { queueMapRev, saveQueueMap } from "./queueMapStore";
import { memoryStore } from "@/lib/store/memory";
import { type Since, floorInfo, initIdentity, initMsg, newSent, tickMsg } from "./snapshot";
import { LEDGER_WINDOW, ledgerTotals } from "@/lib/ledgerAgg";
import { emptyData, mergeMsg } from "@/lib/client/merge";
import { canViewAs } from "./session";
import { peopleFor } from "@/lib/engine/scope";

// Real implementations, wrapped so a test can see whether a snapshot used the per-batch indexes.
vi.mock("./tickShared", async orig => {
  const m = await orig<typeof import("./tickShared")>();
  return { ...m, agentByUid: vi.fn(m.agentByUid) };
});

const ORG: Team[] = [
  { team: "Team Alpha", tl: "Rina Velasco", mgr: "Ava Santiago", lob: "PAP Intake" },
  { team: "Team Bravo", tl: "Marco Tan", mgr: "Ava Santiago", lob: "PAP Intake" },
];
const AGENTS = [
  { uid: "u-amara", name: "Amara Reyes", team: "Team Alpha", state: "avail" as const },
  { uid: "u-joshua", name: "Joshua Lim", team: "Team Alpha", state: "avail" as const },
  { uid: "u-bea", name: "Bea Santos", team: "Team Bravo", state: "avail" as const },
];
const BATCH = { toasts: [], nudges: [] };
const ADMIN: View = { role: "admin", who: null };
const ME = { domainId: "AG12345", name: "Ada Admin", role: "admin" as const, who: null, org: "commercial" as const };
const AGENT_ME = { domainId: "AG23456", name: "Amara Reyes", role: "agent" as const, who: "u-amara", org: "commercial" as const };
const FLOOR = floorInfo("commercial", [{ org: "commercial", role: "admin", who: null }], true, ["commercial"]);

describe("canViewAs", () => {
  it("is for developers (rtmdevs), whatever their real role", () => {
    expect(canViewAs(ME, new Set(["AG12345"]))).toBe(true);
    expect(canViewAs(ME, new Set())).toBe(false);
    expect(canViewAs(AGENT_ME, new Set(["AG23456"]))).toBe(true);
    expect(canViewAs(AGENT_ME, new Set(["AG12345"]))).toBe(false);
  });
});

describe("initIdentity", () => {
  it("sends the directory only to a developer, and always the real role", () => {
    const { engine } = setup();
    const S = engine.S;
    const admin = initIdentity(S, ME, canViewAs(ME, new Set(["AG12345"])));
    expect(admin.people).not.toBeNull();
    expect(admin.me).toEqual({ name: "Ada Admin", domainId: "AG12345", role: "admin", dev: true });
    expect(initIdentity(S, ME, false).me.dev).toBe(false);
    expect(initIdentity(S, ME, canViewAs(ME, new Set())).people).toBeNull();
    const agent = initIdentity(S, AGENT_ME, canViewAs(AGENT_ME, new Set(["AG12345"])));
    expect(agent.people).toBeNull();
    expect(agent.me.role).toBe("agent");
    const devAgent = initIdentity(S, AGENT_ME, canViewAs(AGENT_ME, new Set(["AG23456"])));
    expect(devAgent.people).not.toBeNull();
    expect(devAgent.me.role).toBe("agent");
  });

  it("an agent gets no directory from initMsg", () => {
    const { rt } = setup();
    const m = initMsg({ ...rt, feed: { kind: "sim" }, pendingNudge: () => null } as unknown as Runtime, { role: "agent", who: "u-amara" }, AGENT_ME, FLOOR);
    expect(m.people).toBeNull();
    expect(m.me.role).toBe("agent");
  });
});

describe("initMsg floor", () => {
  const live = () => ({ ...setup().rt, feed: { kind: "gencloud" }, pendingNudge: () => null } as unknown as Runtime);

  it("carries the floor viewed and the person's orgs, with their role and whether each org is connected", () => {
    const orgs = [{ org: "gbd" as const, role: "tl" as const, who: "u-tl" }, { org: "specialty" as const, role: "agent" as const, who: "u-ag" }];
    const me = { domainId: "AG34567", name: "Tia Lead", role: "tl" as const, who: "u-tl", org: "gbd" as const };
    const m = initMsg(live(), { role: "tl", who: "u-tl" }, me, floorInfo("gbd", orgs, false, ["commercial", "gbd"]));
    expect(m.floor).toBe("gbd");
    expect(m.orgs).toEqual([{ org: "gbd", role: "tl", connected: true }, { org: "specialty", role: "agent", connected: false }]);
    expect(m.canPrivateFloors).toBe(false);
    expect("canSwitchFeed" in m).toBe(false);
  });

  it("lets only a developer have private floors, also while viewing as an agent; an Admin who is not one sees only orgs", () => {
    const m = initMsg(live(), { role: "agent", who: "u-amara" }, ME, FLOOR);
    expect(m.canPrivateFloors).toBe(true);
    expect(m.floor).toBe("commercial");
    const admin = floorInfo("commercial", [{ org: "commercial", role: "admin", who: null }], false, []);
    expect(admin.canPrivateFloors).toBe(false);
  });
});

function setup() {
  const engine = createEngine({});
  engine.reset({ t: 8 * 3600 });
  engine.ingest.onRoster({ org: ORG, agents: AGENTS, people: teamLines(ORG, AGENTS, "") });
  const rt = { engine } as unknown as Runtime;
  const now = (): Since => ({ rev: engine.S.rev, rosterRev: engine.S.rosterRev, mapRev: queueMapRev(), ledgerEpoch: engine.S.ledgerEpoch });
  return { engine, rt, now };
}

describe("tickMsg queue data", () => {
  it("sends membership and the mapping on the first snapshot", () => {
    const { rt, engine } = setup();
    const m = tickMsg(rt, ADMIN, null, BATCH);
    expect(m.members).toEqual({ "Team Alpha": [0, 1], "Team Bravo": [2] });
    expect(Array.isArray(m.queueMap)).toBe(true);
    expect(m.queues).toBe(engine.S.queues);
  });

  it("leaves them out while nothing changed", () => {
    const { rt, now } = setup();
    const m = tickMsg(rt, ADMIN, now(), BATCH);
    expect(m.members).toBeUndefined();
    expect(m.queueMap).toBeUndefined();
    expect(m.queues).toBeDefined();
  });

  it("resends membership after the roster reloads", () => {
    const { rt, engine, now } = setup();
    const since = now();
    engine.ingest.onRoster({ org: ORG, agents: AGENTS, people: teamLines(ORG, AGENTS, "") });
    const m = tickMsg(rt, ADMIN, since, BATCH);
    expect(m.members).toBeDefined();
    expect(m.queueMap).toBeUndefined();
  });

  it("resends the mapping after an upload", async () => {
    const { rt, now } = setup();
    const since = now();
    // Saving to a scratch dir keeps the real mapping untouched; the rev still moves, which is what the stream watches.
    await saveQueueMap([{ tower: "Voice", subTower: "Billing", lob: "Cards", queue: "Team Alpha" }], null, memoryStore({ dir: mkdtempSync(path.join(tmpdir(), "snap-")) }));
    expect(tickMsg(rt, ADMIN, since, BATCH).queueMap).toBeDefined();
  });

  it("scopes membership to the viewer's agents", () => {
    const { rt } = setup();
    const m = tickMsg(rt, { role: "tl", who: "lead:Rina Velasco" }, null, BATCH);
    expect(m.members).toEqual({ "Team Alpha": [0, 1], "Team Bravo": [] });
    const agent = tickMsg(rt, { role: "agent", who: "u-bea" }, null, BATCH);
    expect(agent.members).toEqual({ "Team Alpha": [], "Team Bravo": [2] });
  });
});

describe("tickMsg queues", () => {
  /** A connection with its snapshot, and the engine's queues set to known numbers. */
  function conn(view: View) {
    const s = setup();
    const counts = (n: number) => ({ waiting: n, oldest: 0, answered: n, abandoned: 0, offered: n }) as unknown as NonNullable<typeof s.engine.S.queues>[string];
    s.engine.S.queues = { Alpha: counts(1), Bravo: counts(2), Charlie: counts(3) };
    const sent = newSent();
    const first = tickMsg(s.rt, view, null, { toasts: [], nudges: [] }, sent);
    let since = s.now();
    const next = () => { const m = tickMsg(s.rt, view, since, { toasts: [], nudges: [] }, sent); since = s.now(); return m; };
    return { ...s, counts, first, next };
  }

  it("sends no queues to agents or Senior Leaders", () => {
    const { rt } = setup();
    for (const view of [{ role: "agent", who: "u-amara" }, { role: "senior", who: null }] as View[]) {
      const m = tickMsg(rt, view, null, BATCH, newSent());
      expect(m.queues).toBeUndefined();
      expect(m.queuesChanged).toBeUndefined();
    }
  });

  it("sends a leader all queues on a snapshot, then only those that changed", () => {
    const { first, next, engine, counts } = conn({ role: "tl", who: "lead:Rina Velasco" });
    expect(Object.keys(first.queues!)).toEqual(["Alpha", "Bravo", "Charlie"]);
    const quiet = next();
    expect(quiet.queues).toBeUndefined();
    expect(quiet.queuesChanged).toBeUndefined();
    engine.S.queues = { ...engine.S.queues, Bravo: counts(9) };
    const m = next();
    expect(m.queues).toBeUndefined();
    expect(m.queuesChanged).toEqual({ Bravo: counts(9) });
    expect(next().queuesChanged).toBeUndefined();
  });

  it("resends all queues when a queue disappears", () => {
    const { next, engine } = conn(ADMIN);
    const { Bravo: _gone, ...rest } = engine.S.queues!;
    engine.S.queues = rest;
    const m = next();
    expect(Object.keys(m.queues!)).toEqual(["Alpha", "Charlie"]);
    const merged = mergeMsg({ ...emptyData(), queues: { Alpha: rest.Alpha, Bravo: _gone, Charlie: rest.Charlie } }, JSON.parse(JSON.stringify(m)));
    expect(Object.keys(merged.queues)).toEqual(["Alpha", "Charlie"]);
    expect(next().queues).toBeUndefined();
  });

  it("resends all queues after a roster reload", () => {
    const { next, engine } = conn(ADMIN);
    engine.ingest.onRoster({ org: ORG, agents: AGENTS, people: teamLines(ORG, AGENTS, "") });
    expect(Object.keys(next().queues!)).toEqual(["Alpha", "Bravo", "Charlie"]);
  });
});

describe("tickMsg deltas for one connection", () => {
  /** A connection that has had its snapshot, as the stream route keeps it. */
  function connected() {
    const s = setup();
    const rt = { ...s.rt, feed: { kind: "sim" }, pendingNudge: () => null } as unknown as Runtime;
    const sent = newSent();
    const init = initMsg(rt, ADMIN, ME, FLOOR, sent);
    let since = s.now();
    /** The next tick's message, as the stream route would send it. */
    const next = (batch = { toasts: [], nudges: [] }) => { const m = tickMsg(rt, ADMIN, since, batch, sent); since = s.now(); return m; };
    return { ...s, rt, init, next };
  }

  it("sends everything on connect, then nothing that has not changed", () => {
    const { init, engine, next } = connected();
    expect(init.agents).toHaveLength(3);
    expect(init.rules).toBeDefined();
    expect(init.incidentAgg).toBeDefined();
    expect(init.org).toBeDefined();
    expect(init.queues).toBeDefined();
    engine.tick();
    const m = next();
    expect(m.agents).toBeUndefined();
    expect(m.agentsChanged).toBeUndefined();
    expect(m.rules).toBeUndefined();
    expect(m.incidentAgg).toBeUndefined();
    expect(m.incidentAggChanged).toBeUndefined();
    expect(m.org).toBeUndefined();
    expect(m.queues).toBeUndefined();
  });

  it("sends only the agent whose state changed, with when it began", () => {
    const { engine, next } = connected();
    engine.ingest.onAgentState({ uid: "u-bea", state: "acw" });
    engine.tick();
    const m = next();
    expect(m.agents).toBeUndefined();
    expect(m.agentsChanged).toHaveLength(1);
    expect(m.agentsChanged![0]).toMatchObject({ uid: "u-bea", state: "acw", stAt: engine.S.agentT });
    expect(m.agentsChanged![0]).not.toHaveProperty("stTime");
  });

  it("resends nothing while the feed is silent: the agents' clock holds with their timers", () => {
    const { engine, next } = connected();
    engine.tick(); // the roster load counts as a heartbeat: timers move with the clock
    expect(next().agentsChanged).toBeUndefined();
    const at = engine.S.agentT;
    // Then no heartbeat and no states: the engine holds every timer while the shift clock moves on.
    for (let i = 0; i < 5; i++) { engine.tick(); expect(next().agentsChanged).toBeUndefined(); }
    expect(engine.S.agentT).toBe(at);
    expect(next().agentT).toBe(at);
  });

  it("sends a rule change once", () => {
    const { engine, next } = connected();
    engine.S.rules = engine.S.rules.map(r => (r.id === "acw" ? { ...r, thr: r.thr + 30 } : r));
    expect(next().rules).toBeDefined();
    expect(next().rules).toBeUndefined();
  });

  it("sends the whole list again after the roster reloads", () => {
    const { engine, next } = connected();
    engine.ingest.onRoster({ org: ORG, agents: AGENTS, people: teamLines(ORG, AGENTS, "") });
    expect(next().agents).toHaveLength(3);
  });
});

describe("tickMsg on the demo floor", () => {
  const nudge = (agentId: string, n: number) => ({ n, agentId, agent: "x", team: "Team Alpha", first: "x", body: "b" });
  const toast = (agentId: string, n: number) => ({ kind: "warn" as const, title: "t", body: "b", instance: { n, agentId, team: "Team Alpha", isFloor: false } as never });
  const demoRt = (rt: Runtime) => ({ ...rt, feed: { kind: "demo" }, demo: { cueAgent: "u-amara", warming: false } }) as unknown as Runtime;

  it("shows the presenter the cue agent's nudge and toasts, and nobody else's", () => {
    const { rt } = setup();
    const batch = { nudges: [nudge("u-amara", 1), nudge("u-joshua", 2)], toasts: [toast("u-amara", 1), toast("u-joshua", 2)] };
    const m = tickMsg(demoRt(rt), ADMIN, null, batch);
    expect(m.nudges.map(n => n.n)).toEqual([1]);
    expect(m.toasts.map(t => t.n)).toEqual([1]);
  });

  it("leaves other roles as they are, and the presenter role as before off the demo floor", () => {
    const { rt } = setup();
    const batch = { nudges: [nudge("u-amara", 1)], toasts: [toast("u-joshua", 2)] };
    expect(tickMsg(demoRt(rt), { role: "tl", who: null }, null, batch).nudges).toEqual([]);
    expect(tickMsg({ ...rt, feed: { kind: "sim" } } as unknown as Runtime, ADMIN, null, batch).nudges).toEqual([]);
    expect(tickMsg({ ...rt, feed: { kind: "sim" } } as unknown as Runtime, ADMIN, null, batch).toasts.map(t => t.n)).toEqual([2]);
  });
});

describe("tickMsg ledger and incidents across ticks", () => {
  function floor() {
    const s = setup();
    const rt = { ...s.rt, feed: { kind: "sim" }, pendingNudge: () => null } as unknown as Runtime;
    const { engine } = s;
    const tl = peopleFor(engine.S, "tl").find(p => p.name === "Rina Velasco")!;
    const views: View[] = [{ role: "tl", who: tl.key }, { role: "agent", who: "u-amara" }, { role: "agent", who: "u-bea" }];
    const conns = views.map(view => ({ view, sent: newSent(), since: null as Since | null }));
    for (const c of conns) { initMsg(rt, c.view, ME, FLOOR, c.sent); c.since = s.now(); }
    /** One engine second, then each connection's message for it. */
    const step = () => { engine.ingest.onHeartbeat(); engine.tick(); const batch = { toasts: [], nudges: [] }; const out = conns.map(c => tickMsg(rt, c.view, c.since, batch, c.sent)); conns.forEach(c => (c.since = s.now())); return out; };
    return { ...s, step };
  }

  it("an old call-out acked now reaches its viewers", () => {
    const { engine, step } = floor();
    engine.ingest.onAgentState({ uid: "u-amara", state: "acw" });
    for (let i = 0; i < 125; i++) step();
    const old = engine.S.ledger.find(r => r.agentId === "u-amara" && r.status === "open");
    expect(old).toBeDefined();
    for (let i = 0; i < 100; i++) step();
    engine.ack(old!.n);
    const [tl, amara, bea] = step();
    expect(tl.ledger!.find(r => r.n === old!.n)).toMatchObject({ status: "acked" });
    expect(amara.ledger!.find(r => r.n === old!.n)).toMatchObject({ status: "acked" });
    expect(bea.ledger!.some(r => r.n === old!.n)).toBe(false);
  });

  it("an incident moving to Investigating is sent", () => {
    const { engine, step } = floor();
    engine.ingest.onAgentState({ uid: "u-amara", state: "acw" });
    for (let k = 0; k < 3; k++) { for (let i = 0; i < 125; i++) step(); engine.ingest.onAgentState({ uid: "u-amara", state: "avail" }); step(); engine.ingest.onAgentState({ uid: "u-amara", state: "acw" }); }
    expect(engine.S.incidents).toHaveLength(1);
    expect(step().every(m => m.incidentAgg === undefined && m.incidentAggChanged === undefined)).toBe(true);
    const count = engine.S.incidents.length;
    engine.invAction(engine.S.incidents[0].inc, "start", undefined, { role: "admin", who: null });
    expect(engine.S.incidents).toHaveLength(count);
    const [tl, amara, bea] = step();
    expect(tl.incidentAggChanged).toMatchObject([{ agentId: "u-amara", total: 1, open: 1 }]);
    expect(amara.incidentAggChanged).toEqual(tl.incidentAggChanged);
    expect(bea.incidentAggChanged).toBeUndefined();
    expect([tl, amara, bea].every(m => m.incidentAgg === undefined)).toBe(true);
  });

  it("a long list of unfinished incidents goes as counts, however long it is", () => {
    const s = setup();
    const { engine } = s;
    const of = (n: number, uid: string) => ({ inc: `INC-2026-${n}`, t: n, agent: uid, agentId: uid, team: "T", rule: "Extended ACW", ruleId: "acw", instances: 3, status: "Open", disposition: "", closedT: null }) as unknown as typeof engine.S.incidents[number];
    engine.restore({ date: "", ledger: [], strikes: {}, floorFired: [], incidents: Array.from({ length: 50_000 }, (_, i) => of(50_000 - i, i % 2 ? "u-amara" : "u-bea")) } as never, "2026-12-17");
    const admin: View = { role: "admin", who: null };
    const sent = newSent();
    const first = tickMsg(s.rt, admin, null, { toasts: [], nudges: [] }, sent);
    let data = mergeMsg(emptyData(), first);
    expect(first.incidentAgg).toHaveLength(2);
    expect(JSON.stringify(first.incidentAgg).length).toBeLessThan(1000);
    const since = s.now();
    // The older agent of the two changes: only theirs is sent, and their place in the list is kept.
    engine.invAction("INC-2026-1", "start", undefined, admin);
    const m = tickMsg(s.rt, admin, since, { toasts: [], nudges: [] }, sent);
    expect(m.incidentAgg).toBeUndefined();
    expect(m.incidentAggChanged!.map(a => a.agentId)).toEqual(["u-amara"]);
    data = mergeMsg(data, m);
    expect(data.incidentAgg).toEqual(tickMsg(s.rt, admin, null, { toasts: [], nudges: [] }, newSent()).incidentAgg);
    expect(data.incidentAgg.map(a => a.agentId)).toEqual(["u-bea", "u-amara"]);
    // An agent with none left (a reset) sends the whole set again.
    engine.restore({ date: "", ledger: [], strikes: {}, floorFired: [], incidents: [of(1, "u-bea")] } as never, "2026-12-17");
    expect(tickMsg(s.rt, admin, since, { toasts: [], nudges: [] }, sent).incidentAgg!.map(a => a.agentId)).toEqual(["u-bea"]);
  });
});

describe("a reset counts as a roster change", () => {
  it("a leader's next tick carries the full queues and org", async () => {
    const { simFloor } = await import("./streamHarness");
    const { sinceNow } = await import("./snapshot");
    const { rt, second } = simFloor({ agents: 32, seconds: 60, seed: 1 });
    const view: View = { role: "admin", who: null };
    const sent = newSent();
    tickMsg(rt, view, null, second(), sent);
    const since = sinceNow(rt);
    rt.engine.reset({ t: 9 * 3600 });
    rt.engine.S.queues = { Q1: { waiting: 2 } as never };
    const msg = tickMsg(rt, view, since, second(), sent);
    expect(msg.queues).toEqual(rt.engine.S.queues);
    expect(msg.org).toEqual([]);
    expect(msg.agents).toBeDefined();
    expect(msg.members).toEqual({});
  });
});

describe("an agent view without a person", () => {
  it("sees nothing, in a snapshot and in a tick", async () => {
    const { simFloor } = await import("./streamHarness");
    const { sinceNow } = await import("./snapshot");
    const { rt, second } = simFloor({ agents: 32, seconds: 600, seed: 1 });
    const view: View = { role: "agent", who: null };
    const S = rt.engine.S;
    expect(S.ledger.some(r => r.isFloor)).toBe(true);
    const b = second();
    for (const since of [null, { ...sinceNow(rt), rev: 0 }]) {
      const msg = tickMsg(rt, view, since, b, newSent());
      expect(msg.ledger).toEqual([]);
      expect(msg.agents ?? []).toEqual([]);
      expect(msg.incidentAgg ?? []).toEqual([]);
    }
  });
});

describe("a first snapshot", () => {
  it("skips the per-batch whole-floor work, and the first tick after it sends no incidents", () => {
    const { rt, now } = setup();
    const spies = [shared.agentByUid] as unknown as { mockClear(): void; mock: { calls: unknown[] } }[];
    for (const view of [ADMIN, { role: "agent", who: "u-amara" }] as View[]) {
      spies.forEach(f => f.mockClear());
      const sent = newSent();
      const snap = tickMsg(rt, view, null, { toasts: [], nudges: [] }, sent);
      expect(spies.map(f => f.mock.calls.length)).toEqual([0]);
      if (view.role === "agent") expect(snap.agents?.map(a => a.id)).toEqual([0]);
      const tick = tickMsg(rt, view, now(), { toasts: [], nudges: [] }, sent);
      expect(tick.incidentAgg).toBeUndefined();
      expect(tick.incidentAggChanged).toBeUndefined();
    }
  });
});

describe("tickMsg call-out window and aggregates", () => {
  /** `count` acknowledged-or-open call-outs for Amara, newest first, as the engine would hold them. */
  function withCallouts(count: number) {
    const s = setup();
    const S = s.engine.S;
    for (let n = 1; n <= count; n++) {
      S.ledger.unshift({
        n, t: 8 * 3600 + n, agent: "Reyes, Amara - AG10001", agentId: "u-amara", isFloor: false, team: "Team Alpha", rule: "Extended ACW", ruleId: "acw",
        val: "130s", stage: "nudge", sev: "low", status: n % 2 ? "open" : "acked", ackT: n % 2 ? null : 8 * 3600 + n + 30, strikes: 1, inc: "", cmt: null, cond: "", rev: ++S.rev,
      } as never);
    }
    return s;
  }

  it("a first snapshot carries the newest LEDGER_WINDOW call-outs and every aggregate, which count them all", () => {
    const { rt } = withCallouts(LEDGER_WINDOW + 100);
    const msg = tickMsg(rt, ADMIN, null, { toasts: [], nudges: [] }, newSent());
    expect(msg.ledger).toHaveLength(LEDGER_WINDOW);
    expect(msg.ledger[0].n).toBe(LEDGER_WINDOW + 100);
    expect(msg.ledgerAgg).toHaveLength(1);
    expect(ledgerTotals(msg.ledgerAgg!)).toMatchObject({ total: LEDGER_WINDOW + 100, open: (LEDGER_WINDOW + 100) / 2, avgResponse: "30s" });
  });

  it("a tick carries the changed call-outs and only the aggregates they changed", () => {
    const { rt, engine, now } = withCallouts(10);
    const sent = newSent();
    tickMsg(rt, ADMIN, null, { toasts: [], nudges: [] }, sent);
    const since = now();
    expect(tickMsg(rt, ADMIN, since, { toasts: [], nudges: [] }, sent).ledgerAggChanged).toBeUndefined();
    engine.ack(1);
    const msg = tickMsg(rt, ADMIN, since, { toasts: [], nudges: [] }, sent);
    expect(msg.ledgerAgg).toBeUndefined();
    expect(msg.ledger.map(r => r.n)).toEqual([1]);
    expect(msg.ledgerAggChanged?.map(a => [a.key, a.open])).toEqual([["u-amara", 4]]);
  });

  it("after call-outs leave the ledger (a new day), the next tick sends the window and every aggregate again", () => {
    const { rt, engine, now } = withCallouts(10);
    const sent = newSent();
    tickMsg(rt, ADMIN, null, { toasts: [], nudges: [] }, sent);
    const since = now();
    engine.newDay(0);
    const msg = tickMsg(rt, ADMIN, since, { toasts: [], nudges: [] }, sent);
    expect(msg.ledger.every(r => r.status === "open")).toBe(true);
    expect(msg.ledgerAgg?.map(a => [a.key, a.stages[0], a.acked])).toEqual([["u-amara", 5, 0]]);
  });

  it("an agent gets only their own aggregate", () => {
    const { rt } = withCallouts(4);
    expect(tickMsg(rt, { role: "agent", who: "u-amara" }, null, { toasts: [], nudges: [] }, newSent()).ledgerAgg?.map(a => a.key)).toEqual(["u-amara"]);
    expect(tickMsg(rt, { role: "agent", who: "u-bea" }, null, { toasts: [], nudges: [] }, newSent()).ledgerAgg).toEqual([]);
  });
});
