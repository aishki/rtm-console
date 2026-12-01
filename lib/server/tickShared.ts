import type { EngineState } from "@/lib/engine/escalation";
import type { Agent, Incident, Instance } from "@/lib/types";
import type { Batch } from "./runtime";

/** Work every stream needs the same answer to, done once per tick (keyed by the batch, so it cannot outlive it). */
interface Shared {
  changed: Map<number, Instance[]>; incidents?: string;
  byUid?: Map<string, Agent>; incidentsBy?: Map<string, Incident[]>; ledgerBy: Map<number, Map<string, Instance[]>>;
}
const shared = new WeakMap<Batch, Shared>();
const sharedOf = (b: Batch): Shared => {
  let s = shared.get(b);
  if (!s) shared.set(b, (s = { changed: new Map(), ledgerBy: new Map() }));
  return s;
};

/**
 * The ledger entries changed after revision `rev`, newest first. An old instance acknowledged now
 * has a new `rev`, so this scans by `rev` rather than stopping at the first old `n`.
 * Streams share one result: after each tick they all hold the same revision.
 */
export function changedSince(S: EngineState, b: Batch, rev: number): Instance[] {
  const s = sharedOf(b);
  let list = s.changed.get(rev);
  if (!list) s.changed.set(rev, (list = S.ledger.filter(r => r.rev > rev)));
  return list;
}

/** The whole incident list as JSON, once per batch: streams compare it with what they last saw. */
export function incidentsPrint(S: EngineState, b: Batch): string {
  const s = sharedOf(b);
  return (s.incidents ??= JSON.stringify(S.incidents));
}

/** Every agent on the floor by uid, once per batch: an agent's stream reads its own row instead of filtering the floor. */
export function agentByUid(S: EngineState, b: Batch): Map<string, Agent> {
  const s = sharedOf(b);
  return (s.byUid ??= new Map(S.agents.map(a => [a.uid, a])));
}

/** The incidents of each agent (by uid), in the order of S.incidents. Unscoped engine data, shared by every stream. */
export function incidentsByAgent(S: EngineState, b: Batch): Map<string, Incident[]> {
  const s = sharedOf(b);
  if (!s.incidentsBy) {
    s.incidentsBy = new Map();
    for (const i of S.incidents) {
      const list = s.incidentsBy.get(i.agentId);
      if (list) list.push(i); else s.incidentsBy.set(i.agentId, [i]);
    }
  }
  return s.incidentsBy;
}

/** The ledger entries changed after `rev` grouped by agent uid, newest first. Floor call-outs belong to no agent. */
export function ledgerByAgent(S: EngineState, b: Batch, rev: number): Map<string, Instance[]> {
  const s = sharedOf(b);
  let by = s.ledgerBy.get(rev);
  if (!by) {
    s.ledgerBy.set(rev, (by = new Map()));
    for (const r of changedSince(S, b, rev)) {
      if (r.isFloor || r.agentId === null) continue;
      const list = by.get(r.agentId);
      if (list) list.push(r); else by.set(r.agentId, [r]);
    }
  }
  return by;
}
