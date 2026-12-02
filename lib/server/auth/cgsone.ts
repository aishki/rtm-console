import { MongoClient, MongoServerError, type Collection, type Document } from "mongodb";
import { env, mongoDbName } from "@/lib/env";
import { normalizeDomainId } from "./domainId";

// CGSONE's MongoDB, shared with cgsone: RTM's two access groups and the log of changes to them.
// Written here: `customgroups` (members of rtmadmins / rtmseniors only) and `rolegrantlogs` (app "RTM").
// Collection names are copied from cgsone's own admin code; they were not confirmed against the live database.

export type AccessRole = "admin" | "senior";
export const GROUP: Record<AccessRole, "rtmadmins" | "rtmseniors"> = { admin: "rtmadmins", senior: "rtmseniors" };

export interface GrantRow { action: "grant" | "revoke"; role: AccessRole; targetDomainId: string; approvedBy: string; approvedAt: Date }

export interface CgsOne {
  /** Normalised Domain IDs in each group. A missing group has no members. */
  members(): Promise<{ admins: string[]; seniors: string[] }>;
  /** Logs first, then adds. "already" when the Domain ID is a member. */
  grant(role: AccessRole, domainId: string, by: string): Promise<"granted" | "already">;
  /** Logs first, then removes every spelling. "absent" when it was not a member. */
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

class MongoCgsOne implements CgsOne {
  constructor(private readonly client: MongoClient) {}

  private col(name: string): Collection<Document> {
    return this.client.db().collection(name);
  }

  private async stored(role: AccessRole): Promise<unknown[]> {
    const doc = await this.col(COLLECTIONS.groups).findOne(
      { name: { $eq: GROUP[role] } },
      { projection: { _id: 0, members: 1 } },
    );
    return Array.isArray(doc?.members) ? doc.members : [];
  }

  async members() {
    const [admins, seniors] = await Promise.all([this.stored("admin"), this.stored("senior")]);
    return { admins: normaliseMembers(admins), seniors: normaliseMembers(seniors) };
  }

  private async log(action: "grant" | "revoke", role: AccessRole, id: string, by: string) {
    try {
      await this.col(COLLECTIONS.log).insertOne({
        app: LOG_APP, action, role: GROUP[role], targetDomainId: id,
        approvedBy: by, approvedAt: new Date(), previousRole: null,
      });
    } catch (e) {
      throw new AccessLogError(e);
    }
  }

  async grant(role: AccessRole, raw: string, by: string): Promise<"granted" | "already"> {
    const id = normalizeDomainId(raw);
    if (!id) throw invalid();
    if (normaliseMembers(await this.stored(role)).includes(id)) return "already";
    await this.log("grant", role, id, by);
    const add = () => this.col(COLLECTIONS.groups).updateOne(
      { name: { $eq: GROUP[role] } },
      { $addToSet: { members: id }, $setOnInsert: { createdAt: new Date() }, $set: { updatedAt: new Date() } },
      { upsert: true },
    );
    let res;
    try {
      res = await add();
    } catch (e) {
      // Two first grants raced to create the group: the other one won, so add to theirs.
      if (e instanceof MongoServerError && e.code === DUPLICATE_KEY) res = await add();
      else throw e;
    }
    return res.modifiedCount === 0 && res.upsertedCount === 0 ? "already" : "granted";
  }

  async revoke(role: AccessRole, raw: string, by: string): Promise<"revoked" | "absent"> {
    const id = normalizeDomainId(raw);
    if (!id) throw invalid();
    const spellings = spellingsOf(await this.stored(role), id);
    if (spellings.length === 0) return "absent";
    await this.log("revoke", role, id, by);
    await this.col(COLLECTIONS.groups).updateOne(
      { name: { $eq: GROUP[role] } },
      { $pull: { members: { $in: spellings } } as Document, $set: { updatedAt: new Date() } },
    );
    return "revoked";
  }

  async history(limit: number) {
    const docs = await this.col(COLLECTIONS.log)
      .find({ app: { $eq: LOG_APP } }, { projection: { _id: 0, action: 1, role: 1, targetDomainId: 1, approvedBy: 1, approvedAt: 1 } })
      .sort({ approvedAt: -1 })
      .limit(Math.max(1, Math.floor(limit)))
      .toArray();
    const rows: GrantRow[] = [];
    for (const d of docs) {
      const role = (Object.keys(GROUP) as AccessRole[]).find(r => GROUP[r] === d.role);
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
