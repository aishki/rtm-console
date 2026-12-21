import type { QueueLoad } from "@/lib/feed/FeedSource";

/** Mapped queues Genesys did not have in the token's org; 0 when the feed watches the saved view. */
export const notInOrg = (q: QueueLoad): number => (q.mapped === null ? 0 : Math.max(0, q.mapped - q.found));

/** The queues an org's feed loaded, in one line: "312 of 320 mapped · 6 not in this org · 2 no permission · members 310". */
export function queueLoadText(q: QueueLoad | null): string {
  if (!q) return "not loaded since start-up";
  const parts = [q.mapped === null ? `${q.watched} from the saved view` : `${q.watched} of ${q.mapped} mapped`];
  if (notInOrg(q)) parts.push(`${notInOrg(q)} not in this org`);
  if (q.forbidden) parts.push(`${q.forbidden} no permission`);
  parts.push(q.withMembers === null ? "members loading" : `members ${q.withMembers}`);
  return parts.join(" · ");
}

/** True when some queue did not load: mapped but missing, left out, or its members failed. */
export const queuesShort = (q: QueueLoad | null): boolean =>
  !!q && (notInOrg(q) > 0 || q.forbidden > 0 || (q.withMembers !== null && q.withMembers < q.watched));

export interface RegionQueues { region: string; orgs: number; reported: number; mapped: number; watched: number; notInOrg: number; forbidden: number; withMembers: number }

/** Queue counts added up per region, in the order the regions first appear. Orgs not loaded yet count in `orgs` only. */
export function queuesByRegion(orgs: { region: string; queues: QueueLoad | null }[]): RegionQueues[] {
  const by = new Map<string, RegionQueues>();
  for (const o of orgs) {
    const r = by.get(o.region) ?? { region: o.region, orgs: 0, reported: 0, mapped: 0, watched: 0, notInOrg: 0, forbidden: 0, withMembers: 0 };
    r.orgs++;
    const q = o.queues;
    if (q) {
      r.reported++;
      r.mapped += q.mapped ?? q.found;
      r.watched += q.watched;
      r.notInOrg += notInOrg(q);
      r.forbidden += q.forbidden;
      r.withMembers += q.withMembers ?? 0;
    }
    by.set(o.region, r);
  }
  return [...by.values()];
}
