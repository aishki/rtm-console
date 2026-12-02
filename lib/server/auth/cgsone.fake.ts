import { normalizeDomainId } from "./domainId";
import { AccessLogError, LOG_APP, normaliseMembers, spellingsOf, type AccessRole, type CgsOne, type GrantRow } from "./cgsone";

export interface FakeOneSeed {
  /** Stored as given, so tests can seed other apps' spellings (lower case, spaces, junk). */
  admins?: unknown[];
  seniors?: unknown[];
  log?: (GrantRow & { app?: string })[];
}

export type FakeCgsOne = CgsOne & {
  stored: Record<AccessRole, unknown[]>;
  log: (GrantRow & { app: string })[];
  /** Make the log write fail, as when rolegrantlogs is unwritable. */
  logFails: boolean;
  /** Make every call fail, as when CGSONE is unreachable. */
  down: boolean;
};

/** An in-memory CGSONE for tests. Mirrors the real one's log-first order and spelling handling. */
export function fakeCgsOne(seed: FakeOneSeed = {}): FakeCgsOne {
  const stored: Record<AccessRole, unknown[]> = { admin: [...(seed.admins ?? [])], senior: [...(seed.seniors ?? [])] };
  const log = (seed.log ?? []).map(r => ({ ...r, app: r.app ?? LOG_APP }));
  const check = () => { if (fake.down) throw new Error("CGSONE is down"); };
  const need = (raw: string) => {
    const id = normalizeDomainId(raw);
    if (!id) throw new Error("invalid Domain ID");
    return id;
  };
  const record = (action: "grant" | "revoke", role: AccessRole, targetDomainId: string, approvedBy: string) => {
    if (fake.logFails) throw new AccessLogError(new Error("log write failed"));
    log.push({ app: LOG_APP, action, role, targetDomainId, approvedBy, approvedAt: new Date() });
  };

  const fake: FakeCgsOne = {
    stored,
    log,
    logFails: false,
    down: false,
    async members() {
      check();
      return { admins: normaliseMembers(stored.admin), seniors: normaliseMembers(stored.senior) };
    },
    async grant(role, raw, by) {
      check();
      const id = need(raw);
      if (normaliseMembers(stored[role]).includes(id)) return "already";
      record("grant", role, id, by);
      stored[role].push(id);
      return "granted";
    },
    async revoke(role, raw, by) {
      check();
      const id = need(raw);
      const spellings = spellingsOf(stored[role], id);
      if (spellings.length === 0) return "absent";
      record("revoke", role, id, by);
      stored[role] = stored[role].filter(m => !spellings.includes(m as string));
      return "revoked";
    },
    async history(limit) {
      check();
      // Newest first; rows written in the same millisecond keep later-written first.
      return log
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => r.app === LOG_APP)
        .sort((a, b) => b.r.approvedAt.getTime() - a.r.approvedAt.getTime() || b.i - a.i)
        .slice(0, limit)
        .map(({ r }) => ({ action: r.action, role: r.role, targetDomainId: r.targetDomainId, approvedBy: r.approvedBy, approvedAt: r.approvedAt }));
    },
  };
  return fake;
}
