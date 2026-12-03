import { mergeAgents } from "@/lib/agentTimes";
import type { QueueMapRow } from "@/lib/import/queueMap";
import type { AgentLeads, AgentView, Incident, Instance, LedgerSummary, Queue, QueueCounts, ReplayMeta, Rule, StreamMsg, Team } from "@/lib/types";
import { STREAM_LEDGER_LIMIT } from "@/lib/ledger/constants";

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
  /** Recent scoped ledger entries for the Console feed and My View. */
  ledger: Instance[];
  /** Exact totals for the full scoped ledger. */
  ledgerSummary: LedgerSummary;
}

/** A console before its first snapshot. */
export const emptyData = (): ConsoleData => ({
  t: 0, mode: "live", staleFor: 0, agentT: 0, agentsLoading: false, replay: null,
  queue: null, rules: [], org: [], agents: [], queues: {}, members: {}, queueMap: [], leads: {}, unsupervised: 0, severalLobs: 0, viewerName: null, incidents: [], ledger: [],
  ledgerSummary: { total: 0, open: 0, acknowledged: 0, avgResponseSeconds: null, byStage: { nudge: 0, lead: 0, ops: 0 } },
});

/** Merge changed and new instances into the newest-first ledger. */
export function mergeLedger(old: Instance[], delta: Instance[]): Instance[] {
  if (!delta.length) return old;
  const merged = new Map(old.map(r => [r.n, r]));
  for (const row of delta) merged.set(row.n, row);
  return [...merged.values()].sort((a, b) => b.n - a.n).slice(0, STREAM_LEDGER_LIMIT);
}

/** The console's data after one stream message: a snapshot (init) starts over, a tick changes only what it carries. */
export function mergeMsg(prev: ConsoleData, msg: StreamMsg): ConsoleData {
  const init = msg.type === "init";
  return {
    t: msg.t, mode: msg.mode, staleFor: msg.staleFor, agentT: msg.agentT, agentsLoading: msg.agentsLoading ?? false, replay: msg.replay, queue: msg.queue,
    // Left out of a tick means unchanged.
    rules: msg.rules ?? prev.rules, incidents: msg.incidents ?? prev.incidents, org: msg.org ?? prev.org, queues: msg.queues ?? (msg.queuesChanged ? { ...prev.queues, ...msg.queuesChanged } : init ? {} : prev.queues),
    agents: msg.agents ?? mergeAgents(prev.agents, msg.agentsChanged),
    members: msg.members ?? (init ? {} : prev.members), leads: msg.leads ?? (init ? {} : prev.leads),
    unsupervised: msg.unsupervised ?? (init || msg.leads ? 0 : prev.unsupervised), severalLobs: msg.severalLobs ?? (init || msg.leads ? 0 : prev.severalLobs),
    viewerName: msg.viewerName ?? null, queueMap: msg.queueMap ?? (init ? [] : prev.queueMap),
    ledger: init ? msg.ledger : mergeLedger(prev.ledger, msg.ledger),
    ledgerSummary: msg.ledgerSummary ?? (init ? emptyData().ledgerSummary : prev.ledgerSummary),
  };
}
