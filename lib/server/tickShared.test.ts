import { describe, expect, it } from "vitest";
import type { Instance } from "@/lib/types";
import type { EngineState } from "@/lib/engine/escalation";
import { scopeAgents, scopeIncidents, scopeLedger } from "@/lib/engine/scope";
import type { View } from "@/lib/types";
import { simFloor } from "./streamHarness";
import { agentByUid, changedSince, incidentsByAgent, incidentsPrint, ledgerByAgent } from "./tickShared";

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

describe("incidentsPrint", () => {
  it("is the incident list as JSON, once per batch", () => {
    const b = { toasts: [], nudges: [] };
    expect(incidentsPrint(S, b)).toBe(JSON.stringify(S.incidents));
    expect(incidentsPrint({ ...S, incidents: [] } as unknown as EngineState, b)).toBe(JSON.stringify(S.incidents));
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
        expect(incidentsByAgent(E, b).get(uid) ?? []).toEqual(scopeIncidents(E, v, E.incidents));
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
