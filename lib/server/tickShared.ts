import type { EngineState } from "@/lib/engine/escalation";
import type { Agent, Instance } from "@/lib/types";
import type { Batch } from "./runtime";
import { type IncidentAgg, buildIncidentAggs } from "@/lib/incidentAgg";
import { type LedgerAgg, aggKey, buildAggs } from "@/lib/ledgerAgg";

/** Work every stream needs the same answer to, done once per tick (keyed by the batch, so it cannot outlive it). */
interface Shared {
  changed: Map<number, Instance[]>;
  byUid?: Map<string, Agent>; ledgerBy: Map<number, Map<string, Instance[]>>;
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

/** Every agent on the floor by uid, once per batch: an agent's stream reads its own row instead of filtering the floor. */
export function agentByUid(S: EngineState, b: Batch): Map<string, Agent> {
  const s = sharedOf(b);
  return (s.byUid ??= new Map(S.agents.map(a => [a.uid, a])));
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

/** What one call-out added to its aggregate, so a change to it can be taken out again. */
interface Part { key: string; stage: number; rule: string; open: boolean; ackSec: number | null }
const STAGE_AT = { nudge: 0, lead: 1, ops: 2 } as const;
const partOf = (r: Instance): Part => ({ key: aggKey(r), stage: STAGE_AT[r.stage], rule: r.rule, open: r.status === "open", ackSec: r.ackT === null ? null : r.ackT - r.t });

function apply(a: LedgerAgg, p: Part, sign: 1 | -1): void {
  a.stages[p.stage] += sign;
  const rule = (a.rules[p.rule] ??= [0, 0, 0]);
  rule[p.stage] += sign;
  if (rule[0] + rule[1] + rule[2] === 0) delete a.rules[p.rule];
  if (p.open) a.open += sign;
  if (p.ackSec !== null) { a.acked += sign; a.ackSec += sign * p.ackSec; }
}

interface AggCache { rev: number; epoch: number; aggs: Map<string, LedgerAgg>; parts: Map<number, Part> }
const aggCache = new WeakMap<EngineState, AggCache>();

function rebuild(S: EngineState): AggCache {
  const parts = new Map<number, Part>();
  for (const r of S.ledger) parts.set(r.n, partOf(r));
  return { rev: S.rev, epoch: S.ledgerEpoch, aggs: buildAggs(S.ledger), parts };
}

/**
 * Every agent's and team's call-out counts, unscoped, shared by every stream and every first snapshot. Built in full
 * once per ledger epoch (call-outs only leave the ledger with a new epoch); after that only the call-outs changed
 * since the last call are applied. `changed`, when given, is the ledger changed after `from` (changedSince), which
 * spares a scan when the counts were last brought up to that revision. A changed aggregate is a new object, so one
 * already handed out never changes under its holder.
 */
export function ledgerAggs(S: EngineState, hint?: { from: number; changed: Instance[] }): Map<string, LedgerAgg> {
  let c = aggCache.get(S);
  if (!c || c.epoch !== S.ledgerEpoch) aggCache.set(S, (c = rebuild(S)));
  if (c.rev === S.rev) return c.aggs;
  const changed = hint && hint.from === c.rev ? hint.changed : S.ledger.filter(r => r.rev > c.rev);
  const copied = new Set<string>();
  const touch = (key: string, r: Instance): LedgerAgg => {
    let a = c.aggs.get(key);
    if (a && !copied.has(key)) a = { ...a, stages: [...a.stages], rules: Object.fromEntries(Object.entries(a.rules).map(([k, v]) => [k, [...v]])) };
    if (!a) a = { key, agentId: r.isFloor ? null : r.agentId, name: r.agent, team: r.team, stages: [0, 0, 0], open: 0, acked: 0, ackSec: 0, rules: {} };
    copied.add(key);
    c.aggs.set(key, a);
    return a;
  };
  // Oldest first, so the newest call-out's name and team are the ones kept.
  for (let i = changed.length - 1; i >= 0; i--) {
    const r = changed[i];
    const before = c.parts.get(r.n), now = partOf(r);
    if (before) apply(touch(before.key, r), before, -1);
    const a = touch(now.key, r);
    apply(a, now, 1);
    a.name = r.agent; a.team = r.team;
    c.parts.set(r.n, now);
  }
  for (const key of copied) {
    const a = c.aggs.get(key)!;
    if (a.stages[0] + a.stages[1] + a.stages[2] === 0) c.aggs.delete(key);
  }
  c.rev = S.rev;
  return c.aggs;
}

/** Every agent's incident counts, unscoped, and each one as JSON for comparing with what a stream last sent. */
export interface IncidentAggs { rev: number; aggs: Map<string, IncidentAgg>; text: Map<string, string> }
const incidentAggCache = new WeakMap<EngineState, IncidentAggs>();

/** The incident counts, shared by every stream and first snapshot, and built again only when an incident changed. */
export function incidentAggs(S: EngineState): IncidentAggs {
  let c = incidentAggCache.get(S);
  if (!c || c.rev !== S.incidentRev) {
    const aggs = buildIncidentAggs(S.incidents, S.incidentRevs);
    incidentAggCache.set(S, (c = { rev: S.incidentRev, aggs, text: new Map([...aggs].map(([uid, a]) => [uid, JSON.stringify(a)])) }));
  }
  return c;
}
