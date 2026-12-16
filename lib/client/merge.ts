import { mergeAgents } from "@/lib/agentTimes";
import type { QueueMapRow } from "@/lib/import/queueMap";
import { LEDGER_WINDOW, type LedgerAgg, mergeAggs } from "@/lib/ledgerAgg";
import type { AgentLeads, AgentView, Incident, Instance, Queue, QueueCounts, ReplayMeta, Rule, StreamMsg, Team } from "@/lib/types";

/**
 * What the stream feeds into a console: the state a browser builds from a snapshot and the ticks after it.
 * mergeMsg() is the one place its rules live, so a test can build a console from deltas the way the browser does.
 */
export interface ConsoleData {
  t: number;
  mode: "live" | "replay";
  staleFor: number;
  /** The agents' clock: time in state is `agentT - stAt`. It stands still while the feed is silent. */
  agentT: number;
  /** Agents are the saved roster or still waiting for their first state: Offline may not be. */
  agentsLoading: boolean;
  replay: ReplayMeta | null;
  queue: Queue | null;
  rules: Rule[];
  /** Teams in the viewer's span. */
  org: Team[];
  /** The viewer's agents. An agent that did not change keeps the same object from tick to tick. */
  agents: AgentView[];
  /** Every queue's call counts. */
  queues: Record<string, QueueCounts>;
  /** Queue name to the ids of the viewer's agents in it. Kept from the last tick that carried it. */
  members: Record<string, number[]>;
  /** The uploaded queue-to-LOB mapping. Kept from the last tick that carried it. */
  queueMap: QueueMapRow[];
  /** Each of the viewer's agents' Team Lead and Manager, by uid. Kept from the last tick that carried it. */
  leads: Record<string, AgentLeads>;
  /** Admin only: agents on the floor with no supervisor. Kept from the last tick that carried it. */
  unsupervised: number;
  /** Admins: agents whose queues are in more than one LOB. */
  severalLobs: number;
  /** Who the console is viewed as, by name; null for Admin and Senior Leader. */
  viewerName: string | null;
  incidents: Incident[];
  /** The newest LEDGER_WINDOW call-outs in the span, newest first. Totals come from `ledgerAgg`, older rows from GET /api/ledger. */
  ledger: Instance[];
  /** Every call-out aggregate in the span: what the totals, charts and lead rows add up. */
  ledgerAgg: LedgerAgg[];
}

/** A console before its first snapshot. */
export const emptyData = (): ConsoleData => ({
  t: 0, mode: "live", staleFor: 0, agentT: 0, agentsLoading: false, replay: null,
  queue: null, rules: [], org: [], agents: [], queues: {}, members: {}, queueMap: [], leads: {}, unsupervised: 0, severalLobs: 0, viewerName: null, incidents: [], ledger: [], ledgerAgg: [],
});

/**
 * Merge changed and new call-outs into the newest-first window. A changed call-out older than the window is not
 * kept (the window holds only the newest); the window is cut back to `max`.
 */
export function mergeLedger(old: Instance[], delta: Instance[], max = LEDGER_WINDOW): Instance[] {
  if (!delta.length) return old;
  const changed = new Map(delta.map(r => [r.n, r]));
  const merged = old.map(r => { const c = changed.get(r.n); if (c) changed.delete(r.n); return c ?? r; });
  const oldest = old.length >= max ? old[old.length - 1].n : -Infinity;
  const fresh = [...changed.values()].filter(r => r.n > oldest).sort((a, b) => b.n - a.n);
  let out = fresh.length ? [...fresh, ...merged] : merged;
  // Newest first is highest number first: a call-out older than the top one goes into its place.
  if (fresh.length && merged.length && fresh[fresh.length - 1].n < merged[0].n) out = out.sort((a, b) => b.n - a.n);
  return out.length > max ? out.slice(0, max) : out;
}

/** Put changed incidents in their places and new ones on top (they come newest first). */
export function mergeIncidents(old: Incident[], delta: Incident[] | undefined): Incident[] {
  if (!delta?.length) return old;
  const changed = new Map(delta.map(i => [i.inc, i]));
  const merged = old.map(i => { const c = changed.get(i.inc); if (c) changed.delete(i.inc); return c ?? i; });
  return [...changed.values(), ...merged];
}

/** The console's data after one stream message: a snapshot (init) starts over, a tick changes only what it carries. */
export function mergeMsg(prev: ConsoleData, msg: StreamMsg): ConsoleData {
  const init = msg.type === "init";
  return {
    t: msg.t, mode: msg.mode, staleFor: msg.staleFor, agentT: msg.agentT, agentsLoading: msg.agentsLoading ?? false, replay: msg.replay, queue: msg.queue,
    // Left out of a tick means unchanged.
    rules: msg.rules ?? prev.rules, incidents: msg.incidents ?? mergeIncidents(prev.incidents, msg.incidentsChanged), org: msg.org ?? prev.org, queues: msg.queues ?? (msg.queuesChanged ? { ...prev.queues, ...msg.queuesChanged } : init ? {} : prev.queues),
    agents: msg.agents ?? mergeAgents(prev.agents, msg.agentsChanged),
    members: msg.members ?? (init ? {} : prev.members), leads: msg.leads ?? (init ? {} : prev.leads),
    unsupervised: msg.unsupervised ?? (init || msg.leads ? 0 : prev.unsupervised), severalLobs: msg.severalLobs ?? (init || msg.leads ? 0 : prev.severalLobs),
    viewerName: msg.viewerName ?? null, queueMap: msg.queueMap ?? (init ? [] : prev.queueMap),
    // A full window comes with every aggregate (a snapshot, a roster reload, or call-outs left the ledger).
    ledger: init || msg.ledgerAgg ? msg.ledger : mergeLedger(prev.ledger, msg.ledger),
    ledgerAgg: msg.ledgerAgg ?? (msg.ledgerAggChanged ? mergeAggs(prev.ledgerAgg, msg.ledgerAggChanged) : init ? [] : prev.ledgerAgg),
  };
}
