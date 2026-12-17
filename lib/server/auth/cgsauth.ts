import { MongoClient, MongoServerError, type Collection, type Document } from "mongodb";
import { env, mongoDbName } from "@/lib/env";
import { normalizeDomainId } from "./domainId";
import { MAX_FAILURES } from "./rules";

// CGSAuth's MongoDB, shared with cgsone: who may sign in, their password hash, and the lockout and
// audit rows both apps write. Only `loginthrottles` and `loginauditlogs` are ever written here.

export interface Associate { domainId: string; firstName: string; lastName: string }
/** Whether someone on the roster still works here: "inactive" is an account switched off without being marked Terminated. */
export type Standing = "active" | "leave" | "terminated" | "inactive";
export type RosterEntry = Associate & { standing: Standing };
export interface Credential { hash: string; passwordChangedAt: Date | null; mustChangePassword: boolean }
export interface Throttle { passwordFailures: number; lockedUntil: Date | null }
export interface LoginEvent {
  domainId: string;
  outcome: "success" | "bad_password" | "password_locked" | "rate_limited";
  ip: string;
  userAgent: string;
}

export interface CgsAuth {
  /** Active, enabled associates only. */
  associate(domainId: string): Promise<Associate | null>;
  /** Everyone on the roster among these Domain IDs, whatever their standing, by Domain ID. One read for all of them. */
  roster(domainIds: string[]): Promise<Map<string, RosterEntry>>;
  credential(domainId: string): Promise<Credential | null>;
  throttle(domainId: string): Promise<Throttle | null>;
  /** One more wrong password. Returns the new count. */
  addFailure(domainId: string): Promise<number>;
  /** Lock until `until` and reset the count. */
  lock(domainId: string, until: Date): Promise<void>;
  /** A successful sign-in: the password and one-time-code counters and locks all reset. */
  clearFailures(domainId: string): Promise<void>;
  /** Best effort is the caller's job: this throws if the write fails. */
  audit(e: LoginEvent): Promise<void>;
}

const COLLECTIONS = {
  associates: "associates",
  credentials: "associatecredentials",
  throttles: "loginthrottles",
  audit: "loginauditlogs",
} as const;

const DUPLICATE_KEY = 11000;
/** Stands in for a lock time that cannot be read: treated as locked. */
const FAR_FUTURE = new Date("9999-12-31T00:00:00Z");

const asDate = (v: unknown): Date | null => {
  const d = v instanceof Date ? v : typeof v === "number" || typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/**
 * A throttle row as the rest of the app reads it. Fails closed: a lock time that is present but
 * unreadable counts as locked, and a failure count that is unreadable as one wrong password from locking.
 */
export function parseThrottle(doc: Document | null | undefined): Throttle | null {
  if (!doc) return null;
  let lockedUntil: Date | null = null;
  if (doc.lockedUntil !== undefined && doc.lockedUntil !== null) {
    lockedUntil = asDate(doc.lockedUntil);
    if (!lockedUntil) {
      console.error("CGSAuth throttle: lockedUntil is unreadable; treating as locked");
      lockedUntil = FAR_FUTURE;
    }
  }
  let passwordFailures = 0;
  if (doc.passwordFailures !== undefined && doc.passwordFailures !== null) {
    if (typeof doc.passwordFailures === "number" && Number.isFinite(doc.passwordFailures)) {
      passwordFailures = doc.passwordFailures;
    } else {
      console.error("CGSAuth throttle: passwordFailures is unreadable; treating as the maximum");
      passwordFailures = MAX_FAILURES;
    }
  }
  return { passwordFailures, lockedUntil };
}

/** Standing from cgsauth's own fields: its imports set `status` to Active, On Leave or Terminated, and sign-in goes by `active` and `disabled`. */
export function standingOf(doc: { status?: unknown; active?: unknown; disabled?: unknown }): Standing {
  const status = typeof doc.status === "string" ? doc.status.trim().toLowerCase() : "";
  if (status === "terminated") return "terminated";
  if (doc.active !== true || doc.disabled === true) return "inactive";
  return status === "on leave" ? "leave" : "active";
}

const invalid = () => new Error("invalid Domain ID");

class MongoCgsAuth implements CgsAuth {
  constructor(private readonly client: MongoClient) {}

  private col(name: string): Collection<Document> {
    return this.client.db().collection(name);
  }

  async associate(raw: string): Promise<Associate | null> {
    const id = normalizeDomainId(raw);
    if (!id) return null;
    const doc = await this.col(COLLECTIONS.associates).findOne(
      { domainId: { $eq: id }, active: true, disabled: { $ne: true } },
      { projection: { _id: 0, domainId: 1, firstName: 1, lastName: 1 } },
    );
    return doc ? { domainId: String(doc.domainId), firstName: String(doc.firstName ?? ""), lastName: String(doc.lastName ?? "") } : null;
  }

  async roster(raw: string[]): Promise<Map<string, RosterEntry>> {
    const ids = [...new Set(raw.map(normalizeDomainId))].filter((id): id is string => id !== null);
    if (ids.length === 0) return new Map();
    const docs = await this.col(COLLECTIONS.associates).find(
      { domainId: { $in: ids } },
      { projection: { _id: 0, domainId: 1, firstName: 1, lastName: 1, status: 1, active: 1, disabled: 1 } },
    ).toArray();
    return new Map(docs.map(d => [String(d.domainId), {
      domainId: String(d.domainId), firstName: String(d.firstName ?? ""), lastName: String(d.lastName ?? ""), standing: standingOf(d as Document),
    }]));
  }

  async credential(raw: string): Promise<Credential | null> {
    const id = normalizeDomainId(raw);
    if (!id) return null;
    const doc = await this.col(COLLECTIONS.credentials).findOne(
      { domainId: { $eq: id } },
      { projection: { _id: 0, password: 1, passwordChangedAt: 1, mustChangePassword: 1 } },
    );
    if (!doc || typeof doc.password !== "string") return null;
    return {
      hash: doc.password,
      passwordChangedAt: doc.passwordChangedAt instanceof Date ? doc.passwordChangedAt : null,
      mustChangePassword: doc.mustChangePassword === true,
    };
  }

  async throttle(raw: string): Promise<Throttle | null> {
    const id = normalizeDomainId(raw);
    if (!id) return null;
    return parseThrottle(await this.col(COLLECTIONS.throttles).findOne(
      { domainId: { $eq: id } },
      { projection: { _id: 0, passwordFailures: 1, lockedUntil: 1 } },
    ));
  }

  async addFailure(raw: string): Promise<number> {
    const id = normalizeDomainId(raw);
    if (!id) throw invalid();
    const bump = () => this.col(COLLECTIONS.throttles).findOneAndUpdate(
      { domainId: { $eq: id } },
      { $inc: { passwordFailures: 1 } },
      { upsert: true, returnDocument: "after", projection: { _id: 0, passwordFailures: 1 } },
    );
    let doc: Document | null;
    try {
      doc = await bump();
    } catch (e) {
      // Two first failures raced to create the row: the other one won, so increment theirs.
      if (e instanceof MongoServerError && e.code === DUPLICATE_KEY) doc = await bump();
      else throw e;
    }
    return typeof doc?.passwordFailures === "number" ? doc.passwordFailures : 1;
  }

  async lock(raw: string, until: Date): Promise<void> {
    const id = normalizeDomainId(raw);
    if (!id) throw invalid();
    await this.col(COLLECTIONS.throttles).updateOne(
      { domainId: { $eq: id } },
      { $set: { lockedUntil: until, passwordFailures: 0 } },
      { upsert: true },
    );
  }

  async clearFailures(raw: string): Promise<void> {
    const id = normalizeDomainId(raw);
    if (!id) throw invalid();
    await this.col(COLLECTIONS.throttles).updateOne(
      { domainId: { $eq: id } },
      { $set: { passwordFailures: 0, lockedUntil: null, otpFailures: 0, otpLockedUntil: null } },
    );
  }

  async audit(e: LoginEvent): Promise<void> {
    const id = normalizeDomainId(e.domainId);
    if (!id) throw invalid();
    await this.col(COLLECTIONS.audit).insertOne({
      domainId: id,
      method: "password",
      channel: null,
      outcome: e.outcome,
      ip: e.ip,
      userAgent: e.userAgent,
      app: "rtm",
      createdAt: new Date(),
    });
  }
}

const g = globalThis as unknown as { __cgsAuth?: { uri: string; auth: CgsAuth } };

/** The CGSAuth access for this process, or null while MONGODB_URI_CGSAUTH is unset or names no database. The client connects on first use. */
export function cgsAuth(): CgsAuth | null {
  const uri = env().MONGODB_URI_CGSAUTH;
  if (!uri) return null;
  // Without a database in the path the driver falls back to `test`: never talk to that.
  if (!mongoDbName(uri)) {
    console.error("CGSAuth URI names no database; sign-in is off");
    return null;
  }
  if (g.__cgsAuth?.uri !== uri) {
    const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 4000, connectTimeoutMS: 4000, socketTimeoutMS: 4000 });
    g.__cgsAuth = { uri, auth: new MongoCgsAuth(client) };
  }
  return g.__cgsAuth.auth;
}
