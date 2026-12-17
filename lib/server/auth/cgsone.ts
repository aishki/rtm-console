import { MongoClient, MongoServerError, type Collection, type Document } from "mongodb";
import { env, mongoDbName } from "@/lib/env";
import { normalizeDomainId } from "./domainId";

// CGSONE's MongoDB, shared with cgsone: RTM's five access groups (the pilot: only their members sign in, and the group
// sets the role), its developers group and the log of changes to the access groups.
// Written here: `customgroups` (members of the five access groups only) and `rolegrantlogs` (app "RTM"). rtmdevs is only read.
// Collection names are copied from cgsone's own admin code; they were not confirmed against the live database.

export type AccessRole = "admin" | "senior" | "mgr" | "tl" | "agent";
export const GROUP = { admin: "rtmadmins", senior: "rtmseniors", mgr: "rtmmanagers", tl: "rtmteamleads", agent: "rtmagents" } as const satisfies Record<AccessRole, string>;
/** The access roles, highest first. */
export const ACCESS_ROLES: AccessRole[] = ["admin", "senior", "mgr", "tl", "agent"];

/** Normalised Domain IDs in each group, by the field each group is read into. A missing group has no members. */
export interface Members { admins: string[]; seniors: string[]; mgrs: string[]; tls: string[]; agents: string[]; devs: string[] }
/** The Members field an access role's group is read into. */
export const FIELD: Record<AccessRole, Exclude<keyof Members, "devs">> = { admin: "admins", senior: "seniors", mgr: "mgrs", tl: "tls", agent: "agents" };
/** RTM's developers: they may use "View as". Managed in cgsone, never from RTM's Access screen. */
export const DEV_GROUP = "rtmdevs";

export interface GrantRow { action: "grant" | "revoke"; role: AccessRole; targetDomainId: string; approvedBy: string; approvedAt: Date }

export interface CgsOne {
  /** Normalised Domain IDs in each group. A missing group has no members. */
  members(): Promise<Members>;
  /** Logs first, then adds. "already" when the Domain ID is a member. Throws AccessLogError (nothing changed) or AccessApplyError (logged, not applied). */
  grant(role: AccessRole, domainId: string, by: string): Promise<"granted" | "already">;
  /** As grant, for many people at once: a log row each, then one write. Answers the Domain IDs it added (members and repeats are left out). */
  grantMany(role: AccessRole, domainIds: string[], by: string): Promise<string[]>;
  /** Logs first, then removes every spelling. "absent" when it was not a member. Throws as grant does. */
  revoke(role: AccessRole, domainId: string, by: string): Promise<"revoked" | "absent">;
  /** RTM's rows only, newest first. */
  history(limit: number): Promise<GrantRow[]>;
}

/** The change was refused because its log row could not be written. */
export class AccessLogError extends Error {
  constructor(cause?: unknown) {
    super("access log write failed", { cause });
    this.name = "AccessLogError";
  }
}

/** The change was logged, but writing the membership then failed, so it was not applied. */
export class AccessApplyError extends Error {
  constructor(cause?: unknown) {
    super("access membership write failed after its log row", { cause });
    this.name = "AccessApplyError";
  }
}

/** Runtime checks behind the types: a known role (own key, not an inherited one) and a valid approver. Returns the approver normalised. */
export function checkChange(role: AccessRole, by: string): string {
  if (typeof role !== "string" || !Object.hasOwn(GROUP, role)) throw new Error("unknown access role");
  const approver = normalizeDomainId(by);
  if (!approver) throw new Error("invalid approver Domain ID");
  return approver;
}

/** A history page size: a finite number, at least 1. */
export function checkLimit(limit: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) throw new Error("history limit must be a finite number");
  return Math.max(1, Math.floor(limit));
}

/** The role a logged group name stands for, or null for another app's group. */
export const roleOfGroup = (group: unknown): AccessRole | null =>
  (Object.keys(GROUP) as AccessRole[]).find(r => GROUP[r] === group) ?? null;

export const LOG_APP = "RTM";
const COLLECTIONS = { groups: "customgroups", log: "rolegrantlogs" } as const;
const DUPLICATE_KEY = 11000;

/** Members as other apps may have stored them (any case, stray spaces, junk): trimmed, upper-cased, valid and unique. */
export function normaliseMembers(raw: unknown[]): string[] {
  const out = new Set<string>();
  for (const m of raw) {
    const id = normalizeDomainId(m);
    if (id) out.add(id);
  }
  return [...out];
}

/** The stored spellings in `raw` that are `id` once normalised (so a pull removes them all). */
export function spellingsOf(raw: unknown[], id: string): string[] {
  return raw.filter((m): m is string => typeof m === "string" && normalizeDomainId(m) === id);
}

const invalid = () => new Error("invalid Domain ID");

/** The valid, unique Domain IDs in `raw` that are not among the `stored` members. Throws when any is not a Domain ID. */
export function newMembers(raw: string[], stored: unknown[]): string[] {
  if (raw.some(id => !normalizeDomainId(id))) throw invalid();
  const have = new Set(normaliseMembers(stored));
  return normaliseMembers(raw).filter(id => !have.has(id));
}

class MongoCgsOne implements CgsOne {
  constructor(private readonly client: MongoClient) {}

  private col(name: string): Collection<Document> {
    return this.client.db().collection(name);
  }

  private stored(role: AccessRole): Promise<unknown[]> {
    return this.storedIn(GROUP[role]);
  }

  private async storedIn(group: string): Promise<unknown[]> {
    const doc = await this.col(COLLECTIONS.groups).findOne(
      { name: { $eq: group } },
      { projection: { _id: 0, members: 1 } },
    );
    return Array.isArray(doc?.members) ? doc.members : [];
  }

  async members(): Promise<Members> {
    const [groups, devs] = await Promise.all([Promise.all(ACCESS_ROLES.map(r => this.stored(r))), this.storedIn(DEV_GROUP)]);
    const out = { devs: normaliseMembers(devs) } as Members;
    ACCESS_ROLES.forEach((r, i) => { out[FIELD[r]] = normaliseMembers(groups[i]); });
    return out;
  }

  private async log(action: "grant" | "revoke", role: AccessRole, ids: string[], by: string) {
    const approvedAt = new Date();
    try {
      await this.col(COLLECTIONS.log).insertMany(ids.map(id => ({
        app: LOG_APP, action, role: GROUP[role], targetDomainId: id,
        approvedBy: by, approvedAt, previousRole: null,
      })));
    } catch (e) {
      throw new AccessLogError(e);
    }
  }

  async grant(role: AccessRole, raw: string, by: string): Promise<"granted" | "already"> {
    return (await this.grantMany(role, [raw], by)).length ? "granted" : "already";
  }

  async grantMany(role: AccessRole, raw: string[], by: string): Promise<string[]> {
    const approver = checkChange(role, by);
    const ids = newMembers(raw, await this.stored(role));
    if (ids.length === 0) return [];
    await this.log("grant", role, ids, approver);
    const add = () => this.col(COLLECTIONS.groups).updateOne(
      { name: { $eq: GROUP[role] } },
      { $addToSet: { members: { $each: ids } }, $setOnInsert: { createdAt: new Date() }, $set: { updatedAt: new Date() } },
      { upsert: true },
    );
    let res;
    try {
      try {
        res = await add();
      } catch (e) {
        // Two first grants raced to create the group: the other one won, so add to theirs.
        if (e instanceof MongoServerError && e.code === DUPLICATE_KEY) res = await add();
        else throw e;
      }
    } catch (e) {
      throw new AccessApplyError(e);
    }
    return res.modifiedCount === 0 && res.upsertedCount === 0 ? [] : ids;
  }

  async revoke(role: AccessRole, raw: string, by: string): Promise<"revoked" | "absent"> {
    const approver = checkChange(role, by);
    const id = normalizeDomainId(raw);
    if (!id) throw invalid();
    const spellings = spellingsOf(await this.stored(role), id);
    if (spellings.length === 0) return "absent";
    await this.log("revoke", role, [id], approver);
    try {
      await this.col(COLLECTIONS.groups).updateOne(
        { name: { $eq: GROUP[role] } },
        { $pull: { members: { $in: spellings } } as Document, $set: { updatedAt: new Date() } },
      );
    } catch (e) {
      throw new AccessApplyError(e);
    }
    return "revoked";
  }

  async history(limit: number) {
    const n = checkLimit(limit);
    const docs = await this.col(COLLECTIONS.log)
      .find({ app: { $eq: LOG_APP } }, { projection: { _id: 0, action: 1, role: 1, targetDomainId: 1, approvedBy: 1, approvedAt: 1 } })
      .sort({ approvedAt: -1 })
      .limit(n)
      .toArray();
    const rows: GrantRow[] = [];
    for (const d of docs) {
      const role = roleOfGroup(d.role);
      if (!role || (d.action !== "grant" && d.action !== "revoke") || !(d.approvedAt instanceof Date)) continue;
      rows.push({ action: d.action, role, targetDomainId: String(d.targetDomainId ?? ""), approvedBy: String(d.approvedBy ?? ""), approvedAt: d.approvedAt });
    }
    return rows;
  }
}

// On globalThis: instrumentation (boot) and route bundles load separate copies of this module.
const g = globalThis as unknown as { __cgsOne?: { uri: string; one: CgsOne } };

/** The CGSONE access for this process, or null while MONGODB_URI_CGSONE is unset or names no database. The client connects on first use. */
export function cgsOne(): CgsOne | null {
  const uri = env().MONGODB_URI_CGSONE;
  if (!uri) return null;
  // Without a database in the path the driver falls back to `test`: never talk to that.
  if (!mongoDbName(uri)) {
    console.error("CGSONE URI names no database; access is managed in server settings");
    return null;
  }
  if (g.__cgsOne?.uri !== uri) {
    const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 4000, connectTimeoutMS: 4000, socketTimeoutMS: 4000 });
    g.__cgsOne = { uri, one: new MongoCgsOne(client) };
  }
  return g.__cgsOne.one;
}
