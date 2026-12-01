import { describe, expect, it } from "vitest";
import { type ConsoleData, emptyData, mergeMsg } from "@/lib/client/merge";
import { PERMS } from "@/lib/engine/scope";
import type { Batch, Runtime } from "./runtime";
import { type Sent, type Since, newSent, sinceNow, tickMsg } from "./snapshot";
import { simFloor, viewsOf } from "./streamHarness";
import type { StreamMsg, TickMsg, View } from "@/lib/types";

/** The message as the browser gets it: encoded and decoded, so the console never shares objects with the engine. */
const wire = (msg: TickMsg): StreamMsg => JSON.parse(JSON.stringify(msg)) as StreamMsg;

interface Conn { view: View; sent: Sent; since: Since; data: ConsoleData }

/**
 * What a console shows, in a form two consoles can be compared by. Queue numbers count for the roles
 * with the Console tab; for the others only while a snapshot (`snap`) still sends them.
 */
function shown(d: ConsoleData, view: View, snap: StreamMsg) {
  return {
    agents: [...d.agents].sort((a, b) => a.id - b.id),
    ledger: d.ledger, incidents: d.incidents, org: d.org, members: d.members, leads: d.leads, unsupervised: d.unsupervised, severalLobs: d.severalLobs,
    ...((PERMS[view.role].tabs.includes("console") || snap.queues) && { queues: d.queues }),
  };
}

/**
 * Open a stream for every view on a floor 30 minutes into the shift, play 10 minutes (with `midway` at
 * second 300), then check each console built from the ticks against one built from a fresh snapshot.
 */
function playAndCompare(midway?: (rt: Runtime) => void) {
  const { rt, second } = simFloor({ agents: 120, seconds: 1800, seed: 7 });
  const S = rt.engine.S;
  const b0 = second();
  const conns: Conn[] = viewsOf(S).map(view => {
    const sent = newSent();
    const data = mergeMsg(emptyData(), wire(tickMsg(rt, view, null, b0, sent)));
    return { view, sent, since: sinceNow(rt), data };
  });
  let last: Batch = b0;
  // How many ticks carried a delta, so a run where nothing changed cannot pass for a check.
  const deltas = { ledger: 0, agentsChanged: 0, incidents: 0 };
  for (let i = 1; i <= 600; i++) {
    if (i === 300) midway?.(rt);
    // A queue leaves the feed's set (no roster change): consoles must drop it too.
    if (i === 200) { const [gone, ...rest] = Object.keys(S.queues ?? {}); expect(gone).toBeDefined(); S.queues = Object.fromEntries(rest.map(q => [q, S.queues![q]])); }
    // Leaders ack as they go, the oldest call-out still open first: an old instance changes, and every console that has it must follow.
    if (i % 60 === 0) { const old = S.ledger.findLast(r => r.status === "open"); if (old) rt.engine.ack(old.n); }
    last = second();
    for (const c of conns) {
      const msg = tickMsg(rt, c.view, c.since, last, c.sent);
      if (msg.ledger.length) deltas.ledger++;
      if (msg.agentsChanged) deltas.agentsChanged++;
      if (msg.incidents) deltas.incidents++;
      c.data = mergeMsg(c.data, wire(msg));
      c.since = sinceNow(rt);
    }
  }
  expect(Object.values(deltas).every(n => n > 0), JSON.stringify(deltas)).toBe(true);
  for (const c of conns) {
    const snap = wire(tickMsg(rt, c.view, null, last, newSent()));
    const fresh = mergeMsg(emptyData(), snap);
    // The fresh console is the snapshot as sent, not something the merge made up.
    expect(shown(fresh, c.view, snap)).toEqual(shown({ ...emptyData(), ...snap } as ConsoleData, c.view, snap));
    expect(shown(c.data, c.view, snap), `${c.view.role} ${c.view.who ?? ""}`).toEqual(shown(fresh, c.view, snap));
  }
  // The floor is not empty: the comparisons above are of something.
  const admin = conns.find(c => c.view.role === "admin")!;
  expect(admin.data.ledger.length).toBe(S.ledger.length);
  expect(admin.data.incidents.length).toBe(S.incidents.length);
  expect(Object.keys(admin.data.members).length).toBeGreaterThan(0);
  return { rt, conns };
}

// Each case plays 40 minutes of a 120-agent floor and ticks 126 streams for 10 of them: about 3 s alone, longer beside the other test files.
const SLOW = 30_000;

describe("a console built from deltas equals a fresh snapshot", () => {
  it("for every role over 10 minutes", () => {
    const { conns } = playAndCompare();
    // Every role is on the floor.
    expect(new Set(conns.map(c => c.view.role))).toEqual(new Set(["agent", "tl", "mgr", "admin", "senior"]));
  }, SLOW);

  it("reloads the roster mid-run", () => {
    let renamed = "";
    const { rt, conns } = playAndCompare(rt => {
      const S = rt.engine.S;
      const org = S.org.map((t, i) => (i === 0 ? { ...t, team: `${t.team} Renamed` } : { ...t }));
      renamed = org[0].team;
      const team = (name: string) => (name === S.org[0].team ? renamed : name);
      const agents = [
        ...S.agents.map(a => ({ uid: a.uid, name: a.name, team: team(a.team), state: a.state, stTime: a.stTime })),
        ...Array.from({ length: 5 }, (_, i) => ({ uid: `sim:new-${i + 1}`, name: `New Agent ${i + 1}`, team: org[1].team, state: "avail" as const })),
      ];
      // Reporting lines stay as they were; the new agents report to the second team's lead.
      const tl = Object.entries(S.people).find(([, p]) => p.name === org[1].tl)![0];
      const people = [
        ...Object.entries(S.people).map(([uid, p]) => ({ uid, name: p.name, supervisor: p.supervisor })),
        ...agents.slice(-5).map(a => ({ uid: a.uid, name: a.name, supervisor: tl })),
      ];
      rt.engine.ingest.onRoster({ org, agents, people });
    });
    expect(rt.engine.S.agents).toHaveLength(125);
    const admin = conns.find(c => c.view.role === "admin")!;
    expect(admin.data.org.map(t => t.team)).toContain(renamed);
    expect(admin.data.agents).toHaveLength(125);
  }, SLOW);

  it("people change", () => {
    let moved = "";
    const { rt, conns } = playAndCompare(rt => {
      const S = rt.engine.S;
      // The first agent on the first team moves to the second team's Team Lead.
      const agent = S.agents[0];
      const tl = Object.entries(S.people).find(([, p]) => p.name === S.org[1].tl)![0];
      moved = agent.uid;
      rt.engine.ingest.onPeople?.([{ uid: agent.uid, name: agent.name, supervisor: tl }]);
    });
    const newLead = conns.find(c => c.view.role === "tl" && rt.engine.S.people[moved].supervisor === c.view.who)!;
    expect(newLead.data.agents.map(a => a.uid)).toContain(moved);
  }, SLOW);
});
