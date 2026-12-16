import type { AgentLeads } from "@/lib/types";
import type { IncidentAgg } from "@/lib/incidentAgg";
import type { LedgerAgg } from "@/lib/ledgerAgg";
import { NO_LEADER } from "./format";

/** One row of the Dashboards "Breakdown by Team Lead" table. `queues`: where the Team Lead's agents sit, by name. */
export interface LeadRow { tl: string; mgr: string; agents: number; queues: string[]; n: number; l: number; o: number; ir: number; top: string }

/** The Team Lead and Manager names shown for an agent; NO_LEADER where Genesys and the directory have none. */
export function leadNames(l: AgentLeads | undefined): { tl: string; mgr: string } {
  if (!l?.tl) return { tl: NO_LEADER, mgr: "—" };
  return { tl: l.tl, mgr: l.mgr ?? NO_LEADER };
}

/** Team Leads by name, with agents who have none last. */
export const byLead = (a: { tl: string }, b: { tl: string }): number =>
  Number(a.tl === NO_LEADER) - Number(b.tl === NO_LEADER) || a.tl.localeCompare(b.tl);

/**
 * Each agent's queues by uid: their own team and every queue whose membership lists them,
 * sorted by name. `members` is queue name to agent ids, as the engine keeps it.
 */
export function agentQueues(agents: { id: number; uid: string; team: string }[], members: Record<string, number[]>): Map<string, string[]> {
  const byId = new Map<number, Set<string>>(agents.map(a => [a.id, new Set(a.team ? [a.team] : [])]));
  for (const [queue, ids] of Object.entries(members)) for (const id of ids) byId.get(id)?.add(queue);
  return new Map(agents.map(a => [a.uid, [...byId.get(a.id)!].sort((x, y) => x.localeCompare(y))]));
}

/**
 * The viewer's agents grouped by Team Lead, with the queues they sit in, call-outs by stage (from each agent's
 * call-out aggregate),
 * open incidents and the most frequent rule. With `queue`, only that queue's agents count.
 * Floor call-outs belong to no Team Lead and are left out. Sorted by Team Lead, with agents
 * who have none last.
 */
export function leadRows(
  agents: { uid: string }[],
  leadOf: (uid: string) => AgentLeads | undefined,
  queuesOf: (uid: string) => string[],
  callouts: Pick<LedgerAgg, "agentId" | "stages" | "rules">[],
  incidents: Pick<IncidentAgg, "agentId" | "open">[],
  queue = "",
): LeadRow[] {
  const rows = new Map<string, LeadRow & { rules: Map<string, number>; qs: Set<string> }>();
  const tlOf = new Map<string, string>();
  for (const a of agents) {
    const queues = queuesOf(a.uid);
    if (queue && !queues.includes(queue)) continue;
    const { tl, mgr } = leadNames(leadOf(a.uid));
    tlOf.set(a.uid, tl);
    const r = rows.get(tl) ?? { tl, mgr, agents: 0, queues: [], n: 0, l: 0, o: 0, ir: 0, top: "—", rules: new Map(), qs: new Set() };
    r.agents++;
    for (const q of queues) r.qs.add(q);
    rows.set(tl, r);
  }
  for (const c of callouts) {
    const r = c.agentId ? rows.get(tlOf.get(c.agentId) ?? "") : undefined;
    if (!r) continue;
    r.n += c.stages[0]; r.l += c.stages[1]; r.o += c.stages[2];
    for (const [rule, [n, l, o]] of Object.entries(c.rules)) r.rules.set(rule, (r.rules.get(rule) ?? 0) + n + l + o);
  }
  for (const i of incidents) {
    const r = rows.get(tlOf.get(i.agentId) ?? "");
    if (r) r.ir += i.open;
  }
  return [...rows.values()]
    .map(({ rules, qs, ...r }) => {
      let best: [string, number] | null = null;
      for (const e of rules) if (!best || e[1] > best[1]) best = e;
      return { ...r, queues: [...qs].sort((x, y) => x.localeCompare(y)), top: best ? `${best[0]} ×${best[1]}` : "—" };
    })
    .sort(byLead);
}
