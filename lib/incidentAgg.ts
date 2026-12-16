import type { Incident } from "@/lib/types";

// The incidents' totals, sent instead of the incidents. Unfinished incidents stay until someone closes them, so the
// list can reach tens of megabytes; the screens add up these per-agent counts for the tiles, totals and lead rows, and
// the investigation register reads its rows a page at a time from GET /api/incidents.

/** One rule's incidents for one agent: how many, how many are not closed, and the highest strike that opened one. */
export type RuleIncidents = [count: number, open: number, latest: number];

/** One agent's incidents. */
export interface IncidentAgg {
  agentId: string;
  /** Their name as on the newest incident. */
  name: string;
  total: number;
  /** Not closed yet. */
  open: number;
  /** Rule name to its counts, the rule of the newest incident first. */
  rules: Record<string, RuleIncidents>;
  /** Team on the incident to how many, the newest incident's team first. */
  teams: Record<string, number>;
  /** Place of the newest incident, counted from the oldest: the agent with the highest one comes first. */
  seq: number;
  /** Changes with every change to one of them, notes included, so a screen knows to read its page again. */
  rev: number;
}

/** Every agent's counts, from a newest-first list: the agent with the newest incident first. `revs` is each agent's last change. */
export function buildIncidentAggs(incidents: Incident[], revs: Record<string, number> = {}): Map<string, IncidentAgg> {
  const out = new Map<string, IncidentAgg>();
  incidents.forEach((i, at) => {
    let a = out.get(i.agentId);
    if (!a) out.set(i.agentId, (a = { agentId: i.agentId, name: i.agent, total: 0, open: 0, rules: {}, teams: {}, seq: incidents.length - at, rev: revs[i.agentId] ?? 0 }));
    const r = (a.rules[i.rule] ??= [0, 0, 0]);
    a.total++; r[0]++;
    if (i.status !== "Closed") { a.open++; r[1]++; }
    r[2] = Math.max(r[2], i.instances);
    a.teams[i.team] = (a.teams[i.team] ?? 0) + 1;
  });
  return out;
}

/** The whole span's incidents, and how many are not closed. */
export function incidentTotals(aggs: IncidentAgg[]): { total: number; open: number } {
  let total = 0, open = 0;
  for (const a of aggs) { total += a.total; open += a.open; }
  return { total, open };
}

/** Replace or add the changed agents' counts, keeping the agent with the newest incident first. */
export function mergeIncidentAggs(old: IncidentAgg[], changed: IncidentAgg[]): IncidentAgg[] {
  if (!changed.length) return old;
  const by = new Map(old.map(a => [a.agentId, a]));
  for (const a of changed) by.set(a.agentId, a);
  return [...by.values()].sort((a, b) => b.seq - a.seq);
}
