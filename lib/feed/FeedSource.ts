import type { AgentStateEvent, AgentStats, OrgPerson, Queue, QueueCounts, Roster } from "@/lib/types";

export interface FeedHandlers {
  /** Org model and the agents on shift. Replaces the engine's floor. */
  onRoster(roster: Roster): void;
  onAgentState(event: AgentStateEvent): void;
  /** The floor's numbers, and where the feed has them, each queue's own counts keyed by queue name. */
  onQueue(queue: Queue, byQueue?: Record<string, QueueCounts>): void;
  /** Agents' figures for the day, when the feed reports them (Gencloud); they replace the engine's estimates. */
  onAgentStats?(stats: AgentStats[]): void;
  /** Reporting lines found after the roster (Genesys supervisors, then the CGS directory). They add to or replace what the engine has. */
  onPeople?(people: OrgPerson[]): void;
  /** True while the roster and everyone's first state are on their way (Gencloud, after connecting); false once they are in. */
  onAgentsLoading?(loading: boolean): void;
  /** How many queues the feed found and watches (Gencloud): once they are resolved, and again once their members are in. */
  onQueuesLoaded?(load: QueueLoad): void;
  /** Proof of life. The engine treats a second without any feed activity as stale. */
  onHeartbeat(): void;
}

/**
 * The queues a Gencloud feed loaded. `mapped`: queue names the queue map gives this org (null when it watches the saved
 * view instead); `found`: those Genesys has in the token's org; `watched`: the ones polled, after `forbidden` (whose
 * statistics the token may not read) are left out; `withMembers`: watched queues whose members loaded, null until that
 * pass ends. `at`: when this was reported (ISO). `missing` names the queues behind the gaps, A to Z: mapped but not in the
 * org, left out for permission, and watched with no members loaded (null until that pass ends).
 */
export interface QueueLoad {
  mapped: number | null; found: number; watched: number; forbidden: number; withMembers: number | null; at: string;
  missing: { notInOrg: string[]; noPermission: string[]; noMembers: string[] | null };
}

/**
 * Where agent states, queue metrics and heartbeats come from. The engine never knows which
 * adapter is behind this: Gencloud or the simulator on the live floor, a CSV during replay.
 */
export interface FeedSource {
  readonly kind: "gencloud" | "sim" | "csv" | "demo";
  /** Start delivering to the handlers. Returns an unsubscribe function. */
  subscribe(handlers: FeedHandlers): () => void;
  /**
   * Clock-driven feeds (simulator, CSV replay) emit what happened during engine second `t`.
   * Push feeds (Gencloud) deliver on their own schedule and leave this out.
   */
  tick?(t: number): void;
}
