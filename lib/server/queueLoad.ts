// What each org's Gencloud feed last reported about its queues, for the Developer area. On globalThis: the feed runs in
// the boot bundle and the status route in its own. In memory: a restart loads the queues again and reports anew.
import type { QueueLoad } from "@/lib/feed/FeedSource";
import type { OrgId } from "@/lib/orgs";

const g = globalThis as typeof globalThis & { __rtmQueueLoad?: Map<OrgId, QueueLoad> };
const loads = (g.__rtmQueueLoad ??= new Map());

/** The org's feed loaded its queues (or their members). Replaces what it said before. */
export const noteQueueLoad = (org: OrgId, load: QueueLoad): void => { loads.set(org, load); };

/** What the org's feed last reported since start-up; null when it has not loaded queues yet. */
export const queueLoad = (org: OrgId): QueueLoad | null => loads.get(org) ?? null;
