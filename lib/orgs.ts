import type { QueueMapRow } from "@/lib/import/queueMap";
import { queueKey } from "@/lib/queueStats";

// The Genesys organizations the console can watch, one at a time. Each lives in a region with its
// own API address, and has its own token, users and queues. Shared by the server and the dev bar.

export type OrgId = "commercial" | "gbd" | "specialty" | "ingenio" | "caremore";

export interface GenesysOrg {
  id: OrgId;
  /** As the queue map's Org column writes it. */
  name: string;
  region: "US East" | "US West";
  apiBase: string;
}

export const ORGS: GenesysOrg[] = [
  { id: "commercial", name: "Anthem Commercial", region: "US East", apiBase: "https://api.mypurecloud.com" },
  { id: "gbd", name: "Anthem GBD", region: "US West", apiBase: "https://api.usw2.pure.cloud" },
  { id: "specialty", name: "Anthem Specialty", region: "US West", apiBase: "https://api.usw2.pure.cloud" },
  { id: "ingenio", name: "Anthem Ingenio", region: "US West", apiBase: "https://api.usw2.pure.cloud" },
  { id: "caremore", name: "Caremore", region: "US West", apiBase: "https://api.usw2.pure.cloud" },
];

export const DEFAULT_ORG: OrgId = "commercial";

export const isOrgId = (x: unknown): x is OrgId => ORGS.some(o => o.id === x);
export const orgOf = (id: OrgId): GenesysOrg => ORGS.find(o => o.id === id)!;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The queue map's rows for an org, by its Org column. A row with no Org applies to every org. */
export function queueMapFor(rows: QueueMapRow[], org: OrgId): QueueMapRow[] {
  const name = norm(orgOf(org).name);
  return rows.filter(r => !r.org || norm(r.org) === name);
}

/** Queue map rows for one org the console does not watch: saved, but no feed pulls them. */
export interface OtherOrgQueues { org: string; queues: string[] }

/**
 * The queue map's rows whose Org column names none of the console's orgs, grouped by that org as first spelt, the
 * names once each, A to Z; the org with the most first.
 */
export function otherOrgQueues(rows: QueueMapRow[]): OtherOrgQueues[] {
  const ours = new Set(ORGS.map(o => norm(o.name)));
  const by = new Map<string, { org: string; queues: Map<string, string> }>();
  for (const r of rows) {
    if (!r.org?.trim() || ours.has(norm(r.org))) continue;
    const g = by.get(norm(r.org)) ?? by.set(norm(r.org), { org: r.org.trim(), queues: new Map() }).get(norm(r.org))!;
    const k = r.queue.trim().toUpperCase();
    if (!g.queues.has(k)) g.queues.set(k, r.queue.trim());
  }
  return [...by.values()]
    .map(g => ({ org: g.org, queues: [...g.queues.values()].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => b.queues.length - a.queues.length || a.org.localeCompare(b.org));
}

/** The queue map's queues with a blank Org, once each, A to Z: every org's feed looks for them, so all but one say they are not in the org. */
export function noOrgQueues(rows: QueueMapRow[]): string[] {
  const out = new Map<string, string>();
  for (const r of rows) if (!r.org?.trim() && !out.has(queueKey(r.queue))) out.set(queueKey(r.queue), r.queue.trim());
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}

/** The queue map's queues for an org. */
export const queueNamesFor = (rows: QueueMapRow[], org: OrgId): string[] => queueMapFor(rows, org).map(r => r.queue);

/** The orgs whose set of queues differs between two queue maps: the feeds that must reconnect to watch the new one. */
export function orgsWithChangedQueues(before: QueueMapRow[], after: QueueMapRow[]): OrgId[] {
  const keys = (rows: QueueMapRow[], org: OrgId) => new Set(queueNamesFor(rows, org).map(queueKey));
  return ORGS.map(o => o.id).filter(id => {
    const a = keys(before, id), b = keys(after, id);
    return a.size !== b.size || [...b].some(q => !a.has(q));
  });
}
