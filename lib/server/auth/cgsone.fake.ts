import { normalizeDomainId } from "./domainId";
import {
  ACCESS_ROLES, AccessApplyError, AccessLogError, FIELD, GROUP, LOG_APP, type Members, checkChange, checkLimit, newMembers, normaliseMembers, roleOfGroup, spellingsOf,
  type AccessRole, type CgsOne, type GrantRow,
} from "./cgsone";

/** A role-grant row as stored: `role` is the group name ("rtmadmins"), as cgsone and the real client write it. */
export interface FakeLogRow { app: string; action: "grant" | "revoke"; role: string; targetDomainId: string; approvedBy: string; approvedAt: Date }

export interface FakeOneSeed {
  /** Stored as given, so tests can seed other apps' spellings (lower case, spaces, junk). */
  admins?: unknown[];
  seniors?: unknown[];
  mgrs?: unknown[];
  tls?: unknown[];
  agents?: unknown[];
  /** The rtmdevs group, stored as given. */
  devs?: unknown[];
  /** Stored as given (group names, other apps' rows); `app` defaults to RTM's. */
  log?: (Omit<FakeLogRow, "app"> & { app?: string })[];
}

export type FakeCgsOne = CgsOne & {
  stored: Record<AccessRole, unknown[]>;
  /** The rtmdevs group as stored. */
  devs: unknown[];
  log: FakeLogRow[];
  /** Make the log write fail, as when rolegrantlogs is unwritable. */
  logFails: boolean;
  /** Make the membership write fail after its log row, as when customgroups is unwritable. */
  writeFails: boolean;
  /** Make every call fail, as when CGSONE is unreachable. */
  down: boolean;
};

/** An in-memory CGSONE for tests. Mirrors the real one's checks, log-first order, group names in the log and spelling handling. */
export function fakeCgsOne(seed: FakeOneSeed = {}): FakeCgsOne {
  const stored: Record<AccessRole, unknown[]> = {
    admin: [...(seed.admins ?? [])], senior: [...(seed.seniors ?? [])], mgr: [...(seed.mgrs ?? [])], tl: [...(seed.tls ?? [])], agent: [...(seed.agents ?? [])],
  };
  const log: FakeLogRow[] = (seed.log ?? []).map(r => ({ ...r, app: r.app ?? LOG_APP }));
  const check = () => { if (fake.down) throw new Error("CGSONE is down"); };
  const need = (raw: string) => {
    const id = normalizeDomainId(raw);
    if (!id) throw new Error("invalid Domain ID");
    return id;
  };
  const record = (action: "grant" | "revoke", role: AccessRole, targetDomainId: string, approvedBy: string) => {
    if (fake.logFails) throw new AccessLogError(new Error("log write failed"));
    log.push({ app: LOG_APP, action, role: GROUP[role], targetDomainId, approvedBy, approvedAt: new Date() });
  };
  const apply = (write: () => void) => {
    if (fake.writeFails) throw new AccessApplyError(new Error("membership write failed"));
    write();
  };

  const fake: FakeCgsOne = {
    stored,
    devs: [...(seed.devs ?? [])],
    log,
    logFails: false,
    writeFails: false,
    down: false,
    async members() {
      check();
      const out = { devs: normaliseMembers(fake.devs) } as Members;
      for (const r of ACCESS_ROLES) out[FIELD[r]] = normaliseMembers(stored[r]);
      return out;
    },
    async grant(role, raw, by) {
      return (await fake.grantMany(role, [raw], by)).length ? "granted" : "already";
    },
    async grantMany(role, raw, by) {
      check();
      const approver = checkChange(role, by);
      const ids = newMembers(raw, stored[role]);
      if (ids.length === 0) return [];
      for (const id of ids) record("grant", role, id, approver);
      apply(() => { stored[role].push(...ids); });
      return ids;
    },
    async revoke(role, raw, by) {
      check();
      const approver = checkChange(role, by);
      const id = need(raw);
      const spellings = spellingsOf(stored[role], id);
      if (spellings.length === 0) return "absent";
      record("revoke", role, id, approver);
      apply(() => { stored[role] = stored[role].filter(m => !spellings.includes(m as string)); });
      return "revoked";
    },
    async history(limit) {
      check();
      const n = checkLimit(limit);
      // Newest first; rows written in the same millisecond keep later-written first. Other groups' rows are skipped, as in the real one.
      const rows: GrantRow[] = [];
      for (const { r } of log
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => r.app === LOG_APP)
        .sort((a, b) => b.r.approvedAt.getTime() - a.r.approvedAt.getTime() || b.i - a.i)) {
        const role = roleOfGroup(r.role);
        if (!role) continue;
        rows.push({ action: r.action, role, targetDomainId: r.targetDomainId, approvedBy: r.approvedBy, approvedAt: r.approvedAt });
        if (rows.length === n) break;
      }
      return rows;
    },
  };
  return fake;
}
