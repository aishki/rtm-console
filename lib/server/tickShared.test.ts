import { describe, expect, it } from "vitest";
import type { Instance } from "@/lib/types";
import type { EngineState } from "@/lib/engine/escalation";
import { scopeAgents, scopeIncidents, scopeLedger } from "@/lib/engine/scope";
import type { View } from "@/lib/types";
import { simFloor } from "./streamHarness";
import { agentByUid, changedSince, incidentAggs, ledgerAggs, ledgerByAgent } from "./tickShared";
import { type LedgerAgg, buildAggs } from "@/lib/ledgerAgg";

const inst = (n: number, rev: number) => ({ n, rev }) as Instance;
/** Newest first by n; instance 1 was acknowledged last (rev 9). */
const S = { ledger: [inst(4, 4), inst(3, 3), inst(2, 2), inst(1, 9)], incidents: [{ inc: "INC-1" }] } as unknown as EngineState;

describe("changedSince", () => {
  it("returns only entries with a newer rev, newest first, even when an old n changed", () => {
    expect(changedSince(S, { toasts: [], nudges: [] }, 3).map(r => r.n)).toEqual([4, 1]);
  });
  it("is worked out once per batch and rev", () => {
    const b = { toasts: [], nudges: [] };
    expect(changedSince(S, b, 2)).toBe(changedSince(S, b, 2));
    expect(changedSince(S, b, 4)).not.toBe(changedSince(S, b, 2));
    expect(changedSince(S, b, 4).map(r => r.n)).toEqual([1]);
  });
  it("starts again on the next batch", () => {
    const a = changedSince(S, { toasts: [], nudges: [] }, 2);
    expect(changedSince(S, { toasts: [], nudges: [] }, 2)).not.toBe(a);
  });
});

describe("incidentAggs", () => {
  it("is built once, and again only after an incident changed", () => {
    const { rt } = simFloor({ agents: 120, seconds: 1800, seed: 3 });
    const E = rt.engine.S;
    const before = incidentAggs(E);
    expect(incidentAggs(E)).toBe(before);
    const i = E.incidents[0];
    rt.engine.invAction(i.inc, "start", undefined, { role: "admin", who: null });
    const started = incidentAggs(E);
    expect(started.text.get(i.agentId)).not.toBe(before.text.get(i.agentId));
    // Notes change no count, but a screen showing them must hear of it.
    rt.engine.invAction(i.inc, "note", "Checked the queue", { role: "admin", who: null });
    expect(incidentAggs(E).text.get(i.agentId)).not.toBe(started.text.get(i.agentId));
    // A step that does not fit the status changes nothing.
    const noted = incidentAggs(E);
    rt.engine.invAction(i.inc, "start", undefined, { role: "admin", who: null });
    expect(incidentAggs(E)).toBe(noted);
  });
});

describe("agent indexes", () => {
  it("indexes agree with the scope functions for every agent", () => {
    const { rt, second } = simFloor({ agents: 120, seconds: 1800, seed: 3 });
    const E = rt.engine.S;
    const b = second();
    const agentView = (who: string | null): View => ({ role: "agent", who }) as View;
    const uids = [...E.agents.map(a => a.uid), "nobody:off-floor"];
    // The floor must hold the interesting cases: an agent with entries, and one without any.
    expect(E.agents.some(a => E.ledger.some(r => r.agentId === a.uid))).toBe(true);
    expect(E.agents.some(a => !E.ledger.some(r => r.agentId === a.uid) && !E.incidents.some(i => i.agentId === a.uid))).toBe(true);
    expect(E.incidents.length).toBeGreaterThan(0);
    for (const rev of [0, Math.floor(E.rev / 2), E.rev - 1]) {
      for (const uid of uids) {
        const v = agentView(uid);
        expect(agentByUid(E, b).get(uid) ? [agentByUid(E, b).get(uid)] : []).toEqual(scopeAgents(E, v));
        expect(incidentAggs(E).aggs.get(uid)?.total ?? 0).toBe(scopeIncidents(E, v, E.incidents).length);
        expect(ledgerByAgent(E, b, rev).get(uid) ?? []).toEqual(scopeLedger(E, v, changedSince(E, b, rev)));
      }
    }
  });
  it("floor call-outs and entries with no agent belong to nobody", () => {
    const b = { toasts: [], nudges: [] };
    const E = { ledger: [{ n: 2, rev: 5, agentId: null, isFloor: true }, { n: 1, rev: 5, agentId: "a", isFloor: false }], incidents: [], agents: [] } as unknown as EngineState;
    expect([...ledgerByAgent(E, b, 0).keys()]).toEqual(["a"]);
  });
});

describe("ledgerAggs", () => {
  const sorted = (m: Map<string, LedgerAgg>) => [...m.values()].sort((a, b) => a.key.localeCompare(b.key));

  it("kept up to date call-out by call-out, it matches a full count of the ledger", async () => {
    const { simFloor } = await import("./streamHarness");
    const { rt, second } = simFloor({ agents: 64, seconds: 900, seed: 3 });
    const S = rt.engine.S;
    ledgerAggs(S);
    for (let i = 0; i < 600; i++) {
      second();
      // Now and then a leader acknowledges an old call-out, which changes it in place.
      if (i % 40 === 0) { const open = S.ledger.filter(r => r.status === "open"); if (open.length) rt.engine.ack(open[open.length - 1].n); }
      if (i % 25 === 0) expect(sorted(ledgerAggs(S))).toEqual(sorted(buildAggs(S.ledger)));
    }
    expect(sorted(ledgerAggs(S))).toEqual(sorted(buildAggs(S.ledger)));
  });

  it("never changes an aggregate it has already handed out", () => {
    const S = { ledger: [] as Instance[], rev: 0, ledgerEpoch: 0 } as unknown as EngineState;
    const add = (n: number, status: "open" | "acked") => S.ledger.unshift({ n, t: 0, agent: "A", agentId: "u-a", isFloor: false, team: "T", rule: "R", stage: "nudge", status, ackT: status === "acked" ? 5 : null, rev: ++S.rev } as Instance);
    add(1, "open");
    const first = ledgerAggs(S).get("u-a")!;
    add(2, "acked");
    expect(first.stages).toEqual([1, 0, 0]);
    expect(ledgerAggs(S).get("u-a")!.stages).toEqual([2, 0, 0]);
  });

  it("starts again from the whole ledger on a new epoch, when call-outs have left it", () => {
    const S = { ledger: [] as Instance[], rev: 0, ledgerEpoch: 0 } as unknown as EngineState;
    S.ledger.unshift({ n: 1, t: 0, agent: "A", agentId: "u-a", isFloor: false, team: "T", rule: "R", stage: "nudge", status: "acked", ackT: 3, rev: ++S.rev } as Instance);
    expect(ledgerAggs(S).size).toBe(1);
    S.ledger = []; S.ledgerEpoch++; S.rev++;
    expect(ledgerAggs(S).size).toBe(0);
  });
});
