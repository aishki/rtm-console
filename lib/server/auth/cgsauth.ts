import { MongoClient, MongoServerError, type Collection, type Document } from "mongodb";
import { env } from "@/lib/env";

// CGSAuth's MongoDB, shared with cgsone: who may sign in, their password hash, and the lockout and
// audit rows both apps write. Only `loginthrottles` and `loginauditlogs` are ever written here.

export interface Associate { domainId: string; firstName: string; lastName: string }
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

class MongoCgsAuth implements CgsAuth {
  constructor(private readonly client: MongoClient) {}

  private col(name: string): Collection<Document> {
    return this.client.db().collection(name);
  }

  async associate(domainId: string): Promise<Associate | null> {
    const doc = await this.col(COLLECTIONS.associates).findOne(
      { domainId, active: true, disabled: false },
      { projection: { _id: 0, domainId: 1, firstName: 1, lastName: 1 } },
    );
    return doc ? { domainId: String(doc.domainId), firstName: String(doc.firstName ?? ""), lastName: String(doc.lastName ?? "") } : null;
  }

  async credential(domainId: string): Promise<Credential | null> {
    const doc = await this.col(COLLECTIONS.credentials).findOne(
      { domainId },
      { projection: { _id: 0, password: 1, passwordChangedAt: 1, mustChangePassword: 1 } },
    );
    if (!doc || typeof doc.password !== "string") return null;
    return {
      hash: doc.password,
      passwordChangedAt: doc.passwordChangedAt instanceof Date ? doc.passwordChangedAt : null,
      mustChangePassword: doc.mustChangePassword === true,
    };
  }

  async throttle(domainId: string): Promise<Throttle | null> {
    const doc = await this.col(COLLECTIONS.throttles).findOne(
      { domainId },
      { projection: { _id: 0, passwordFailures: 1, lockedUntil: 1 } },
    );
    if (!doc) return null;
    return {
      passwordFailures: typeof doc.passwordFailures === "number" ? doc.passwordFailures : 0,
      lockedUntil: doc.lockedUntil instanceof Date ? doc.lockedUntil : null,
    };
  }

  async addFailure(domainId: string): Promise<number> {
    const bump = () => this.col(COLLECTIONS.throttles).findOneAndUpdate(
      { domainId },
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

  async lock(domainId: string, until: Date): Promise<void> {
    await this.col(COLLECTIONS.throttles).updateOne({ domainId }, { $set: { lockedUntil: until, passwordFailures: 0 } });
  }

  async clearFailures(domainId: string): Promise<void> {
    await this.col(COLLECTIONS.throttles).updateOne(
      { domainId },
      { $set: { passwordFailures: 0, lockedUntil: null, otpFailures: 0, otpLockedUntil: null } },
    );
  }

  async audit(e: LoginEvent): Promise<void> {
    await this.col(COLLECTIONS.audit).insertOne({
      domainId: e.domainId,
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

/** The CGSAuth access for this process, or null while MONGODB_URI_CGSAUTH is unset. The client connects on first use. */
export function cgsAuth(): CgsAuth | null {
  const uri = env().MONGODB_URI_CGSAUTH;
  if (!uri) return null;
  if (g.__cgsAuth?.uri !== uri) {
    const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 4000, connectTimeoutMS: 4000 });
    g.__cgsAuth = { uri, auth: new MongoCgsAuth(client) };
  }
  return g.__cgsAuth.auth;
}
