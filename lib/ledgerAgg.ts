import type { Instance, Stage } from "@/lib/types";

// The ledger's totals, sent instead of the whole ledger. The stream carries only the newest LEDGER_WINDOW call-outs,
// so the screens add up these per-agent counts for every total, chart and lead row; the Instance Ledger screen
// reads its rows a page at a time from GET /api/ledger.

/** The newest call-outs a stream keeps in the browser: the Console feed, My View and the alerts read from them. */
export const LEDGER_WINDOW = 500;

/** Counts by stage: nudge, leader alert, ops escalation. */
export type StageCounts = [number, number, number];

/** One agent's call-outs (or one team's floor call-outs) on the ledger. */
export interface LedgerAgg {
  /** The agent's uid, or `floor:<team>` for the floor's own call-outs. */
  key: string;
  /** The agent's uid; null for floor call-outs. */
  agentId: string | null;
  /** Their display name as on the newest call-out ("Queue" for the floor's). */
  name: string;
  team: string;
  stages: StageCounts;
  open: number;
  acked: number;
  /** Seconds from firing to acknowledgement, added up over `acked`. */
  ackSec: number;
  /** Rule name to counts by stage. */
  rules: Record<string, StageCounts>;
}

const STAGE_INDEX: Record<Stage, 0 | 1 | 2> = { nudge: 0, lead: 1, ops: 2 };

export const aggKey = (r: Pick<Instance, "agentId" | "isFloor" | "team">): string =>
  r.isFloor || r.agentId === null ? `floor:${r.team}` : r.agentId;

/** Every agent's and team's counts, from a newest-first ledger. */
export function buildAggs(ledger: Instance[]): Map<string, LedgerAgg> {
  const out = new Map<string, LedgerAgg>();
  for (const r of ledger) {
    const key = aggKey(r);
    let a = out.get(key);
    if (!a) out.set(key, (a = { key, agentId: r.isFloor ? null : r.agentId, name: r.agent, team: r.team, stages: [0, 0, 0], open: 0, acked: 0, ackSec: 0, rules: {} }));
    const s = STAGE_INDEX[r.stage];
    a.stages[s]++;
    (a.rules[r.rule] ??= [0, 0, 0])[s]++;
    if (r.status === "open") a.open++;
    if (r.ackT !== null) { a.acked++; a.ackSec += r.ackT - r.t; }
  }
  return out;
}

export interface LedgerTotals { total: number; open: number; acked: number; byStage: Record<Stage, number>; avgResponse: string }

/** The whole span's totals. `avgResponse` is the mean time to acknowledge, e.g. "42s", or "—". */
export function ledgerTotals(aggs: LedgerAgg[]): LedgerTotals {
  const byStage: Record<Stage, number> = { nudge: 0, lead: 0, ops: 0 };
  let open = 0, acked = 0, ackSec = 0;
  for (const a of aggs) {
    byStage.nudge += a.stages[0]; byStage.lead += a.stages[1]; byStage.ops += a.stages[2];
    open += a.open; acked += a.acked; ackSec += a.ackSec;
  }
  return { total: byStage.nudge + byStage.lead + byStage.ops, open, acked, byStage, avgResponse: acked ? Math.round(ackSec / acked) + "s" : "—" };
}

/** Replace or add the changed aggregates; an aggregate with no call-outs left is dropped. */
export function mergeAggs(old: LedgerAgg[], changed: LedgerAgg[]): LedgerAgg[] {
  if (!changed.length) return old;
  const by = new Map(old.map(a => [a.key, a]));
  for (const a of changed) {
    if (a.stages[0] + a.stages[1] + a.stages[2] === 0) by.delete(a.key);
    else by.set(a.key, a);
  }
  return [...by.values()];
}

/** An aggregate for a key with no call-outs left: tells the browser to drop it. */
export const emptyAgg = (key: string): LedgerAgg => ({ key, agentId: null, name: "", team: "", stages: [0, 0, 0], open: 0, acked: 0, ackSec: 0, rules: {} });

/** A chart bar: call-outs by stage for one rule or one agent. `key` tells bars apart, `label` is shown. */
export interface StageBar { key: string; label: string; counts: Record<Stage, number> & { total: number } }

const bar = (key: string, label: string): StageBar => ({ key, label, counts: { nudge: 0, lead: 0, ops: 0, total: 0 } });
const add = (b: StageBar, [n, l, o]: StageCounts) => { b.counts.nudge += n; b.counts.lead += l; b.counts.ops += o; b.counts.total += n + l + o; };
const biggest = (bars: StageBar[], cap?: number) => { const out = bars.sort((a, b) => b.counts.total - a.counts.total); return cap ? out.slice(0, cap) : out; };

/** Call-outs by rule, the floor's own included, biggest first. */
export function ruleBars(aggs: LedgerAgg[]): StageBar[] {
  const m = new Map<string, StageBar>();
  for (const a of aggs) for (const [rule, counts] of Object.entries(a.rules)) {
    let b = m.get(rule);
    if (!b) m.set(rule, (b = bar(rule, rule)));
    add(b, counts);
  }
  return biggest([...m.values()]);
}

/** Call-outs by agent, the floor's own left out, biggest first, at most `cap`. */
export function agentBars(aggs: LedgerAgg[], cap?: number): StageBar[] {
  const out: StageBar[] = [];
  for (const a of aggs) {
    if (!a.agentId) continue;
    const b = bar(a.agentId, a.name);
    add(b, a.stages);
    out.push(b);
  }
  return biggest(out, cap);
}
