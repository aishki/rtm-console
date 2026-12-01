import { defaultRules } from "@/lib/engine/rules";
import { isOrgId } from "@/lib/orgs";
import { loadActiveOrg, saveActiveOrg } from "@/lib/server/tokenStore";
import { RTM_DIR, readQueueMapFile, writeQueueMapFile, writeRosterFile } from "./files";
import type { SavedSubscription, SessionRow, Store } from "./store";

/**
 * Keeps nothing in a database: development without one, unit tests and CSV replays. Rules and their
 * overrides, call-outs, incidents and strikes reset on a restart; the queue map, each org's last roster and the org on screen are kept in `dir`
 * (.rtm/ by default); desktop-alert subscriptions stay in memory.
 * `dir: null` keeps nothing at all (unit tests).
 */
export function memoryStore(opts: { dir?: string | null } = {}): Store {
  const dir = opts.dir === undefined ? RTM_DIR() : opts.dir;
  const sessions = new Map<string, SessionRow>();
  // Only to know which subscriptions go with a session; the app keeps its own copy for sending.
  const subs = new Map<string, SavedSubscription>();
  const dropSubscriptions = (ended: (sessionHash: string) => boolean, orphans = false): string[] => {
    const gone: string[] = [];
    for (const [endpoint, s] of subs) if (s.sessionHash === null ? orphans : ended(s.sessionHash)) { subs.delete(endpoint); gone.push(endpoint); }
    return gone;
  };
  return {
    kind: "memory",
    loadRules: async () => defaultRules(),
    ruleChanged() {},
    overrideChanged() {},
    async loadBoot() {
      const none = { floors: {}, lastInstance: 0, incidentSeq: null };
      if (dir === null) return { queueMap: [], rosters: {}, subscriptions: [], ...none };
      // Rosters are read when an org first needs one.
      const org = loadActiveOrg(dir);
      return { queueMap: readQueueMapFile(dir), rosters: {}, subscriptions: [], ...none, ...(isOrgId(org) && { activeOrg: org }) };
    },
    async saveQueueMap(rows) { if (dir !== null) writeQueueMapFile(rows, dir); },
    rosterChanged(org, roster) { if (dir !== null) writeRosterFile(org, roster, dir); },
    subscriptionSaved(s) { subs.set(s.sub.endpoint, { ...s }); },
    subscriptionDelivered() {},
    subscriptionRemoved(endpoint) { subs.delete(endpoint); },
    activeOrgChanged(org) { if (dir !== null) saveActiveOrg(org, dir); },
    feedSwitched() {},
    shiftStarted() {},
    instanceFired() {},
    instancesAcked() {},
    instanceCommented() {},
    incidentMoved() {},
    floorFiredChanged() {},
    notificationSent() {},
    eventsReceived() {},
    eventsCleared() {},
    async createSession(s) { sessions.set(s.hash, { ...s }); },
    async readSessionRow(hash, now) {
      const s = sessions.get(hash);
      return s && s.expiresAt > now ? { ...s } : null;
    },
    async sessionChecked(hash, at) {
      const s = sessions.get(hash);
      if (s) s.checkedAt = at;
    },
    async setSessionFloor(hash, floor) {
      const s = sessions.get(hash);
      if (s) s.floor = floor;
    },
    async deleteSession(hash) {
      sessions.delete(hash);
      return dropSubscriptions(h => h === hash);
    },
    async purgeSessions(now) {
      const ended = new Set<string>();
      for (const [h, s] of sessions) if (s.expiresAt <= now) { sessions.delete(h); ended.add(h); }
      // Orphans too: no session recorded, or one that is gone.
      return dropSubscriptions(h => ended.has(h) || !sessions.has(h), true);
    },
    flush: async () => {},
    close: async () => {},
  };
}
