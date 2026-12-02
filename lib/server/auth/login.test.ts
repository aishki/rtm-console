import bcrypt from "bcryptjs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Floor } from "@/lib/engine/scope";
import type { SessionRow } from "@/lib/store/store";
import { fakeCgsAuth } from "./cgsauth.fake";
import { type LoginDeps, checkDomainId, resetLimits, signIn } from "./login";
import { hashSession, looksLikeSession } from "./sessions";

const ID = "AG12345";
const ADMIN = "AG99999";
const PASSWORD = "right-pass";
const now = new Date("2030-01-01T12:00:00Z");
const changedAt = new Date("2029-06-01T00:00:00Z");
const meta = { ip: "10.0.0.1", userAgent: "vitest", now };

const UNKNOWN = "We could not find that Domain ID. Check it and try again.";
const WRONG = "Incorrect password. After 10 failed attempts your account locks for 15 minutes.";
const TEMPORARY = "Your password is temporary. Change it in CGS One App, then sign in here.";
const STARTING = "The console is starting. Try again in a minute.";
const UNAVAILABLE = "Sign-in is unavailable right now. Try again shortly.";

const floor: Floor = {
  org: [],
  agents: [{ id: 0, uid: "u-ann", name: "Lee, Ann - AG12345" } as Floor["agents"][number]],
  people: {},
};

/** A loaded floor without AG12345 on it. */
const otherFloor: Floor = { ...floor, agents: [{ id: 1, uid: "u-bo", name: "Bo, Bo - AG55555" } as Floor["agents"][number]] };

let hash: string;
beforeAll(async () => { hash = await bcrypt.hash(PASSWORD, 4); });
beforeEach(() => resetLimits());
afterEach(() => vi.restoreAllMocks());

const seed = (over: { mustChangePassword?: boolean; lockedUntil?: Date; credential?: boolean } = {}) =>
  fakeCgsAuth({
    associates: [{ domainId: ID, firstName: "ann", lastName: "lee" }, { domainId: ADMIN, firstName: "Ada", lastName: "Min" }],
    credentials: over.credential === false ? {} : {
      [ID]: { hash, passwordChangedAt: changedAt, mustChangePassword: over.mustChangePassword ?? false },
    },
    throttles: over.lockedUntil ? { [ID]: { passwordFailures: 0, lockedUntil: over.lockedUntil } } : undefined,
  });

/** One connected org (commercial) with the given floor. */
const one = (f: Floor | null) => [{ org: "commercial" as const, floor: f }];

const deps = (over: Partial<LoginDeps> = {}): LoginDeps & { created: SessionRow[] } => {
  const created: SessionRow[] = [];
  return {
    cgs: seed(),
    floors: () => one(floor),
    lists: { admins: new Set([ADMIN]), seniors: new Set<string>() },
    store: { createSession: vi.fn(async (row: SessionRow) => { created.push(row); }) },
    created,
    ...over,
  };
};

describe("checkDomainId", () => {
  it("answers 404 with the unknown text for a malformed ID", async () => {
    expect(await checkDomainId(deps(), "AG123", "ip", now)).toEqual({ status: 404, error: UNKNOWN });
    expect(await checkDomainId(deps(), 42, "ip", now)).toEqual({ status: 404, error: UNKNOWN });
  });

  it("answers 200 with the normalised ID and its two letters for an associate with a credential on the floor", async () => {
    expect(await checkDomainId(deps(), " ag12345\n", "ip", now)).toEqual({ status: 200, domainId: ID, initials: "AG" });
  });

  it("answers the same 404 when the associate is not on the floor and not listed", async () => {
    expect(await checkDomainId(deps({ floors: () => one(otherFloor) }), ID, "ip", now)).toEqual({ status: 404, error: UNKNOWN });
  });

  it("answers the same 404 when the associate has no credential", async () => {
    expect(await checkDomainId(deps({ cgs: seed({ credential: false }) }), ID, "ip", now)).toEqual({ status: 404, error: UNKNOWN });
  });

  it("answers 503 with the starting text while the floor is not loaded and the ID is not listed", async () => {
    expect(await checkDomainId(deps({ floors: () => one(null) }), ID, "ip", now)).toEqual({ status: 503, error: STARTING });
  });

  it("answers every unlisted ID the same 503 while the floor starts, without asking CGSAuth", async () => {
    const cgs = seed();
    const asked = [vi.spyOn(cgs, "associate"), vi.spyOn(cgs, "credential")];
    const d = deps({ cgs, floors: () => one(null) });
    expect(await checkDomainId(d, ID, "ip", now)).toEqual({ status: 503, error: STARTING });
    expect(await checkDomainId(d, "AG00000", "ip", now)).toEqual({ status: 503, error: STARTING });
    expect(await checkDomainId(deps({ cgs, floors: () => one({ ...floor, agents: [] }) }), "AG00000", "ip", now)).toEqual({ status: 503, error: STARTING });
    for (const spy of asked) expect(spy).not.toHaveBeenCalled();
  });

  it("lets a listed Admin through while the floor is not loaded", async () => {
    const cgs = fakeCgsAuth({
      associates: [{ domainId: ADMIN, firstName: "Ada", lastName: "Min" }],
      credentials: { [ADMIN]: { hash, passwordChangedAt: null, mustChangePassword: false } },
    });
    expect(await checkDomainId(deps({ cgs, floors: () => one(null) }), ADMIN, "ip", now)).toEqual({ status: 200, domainId: ADMIN, initials: "AG" });
  });

  it("answers 503 with the unavailable text when CGSAuth is unset or down", async () => {
    expect(await checkDomainId(deps({ cgs: null }), ID, "ip", now)).toEqual({ status: 503, error: UNAVAILABLE });
    const cgs = seed();
    cgs.down = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await checkDomainId(deps({ cgs }), ID, "ip", now)).toEqual({ status: 503, error: UNAVAILABLE });
  });

  it("answers 429 on the 31st call in a minute", async () => {
    const d = deps();
    for (let i = 0; i < 30; i++) expect((await checkDomainId(d, ID, "ip", now)).status).toBe(200);
    expect((await checkDomainId(d, ID, "ip", now)).status).toBe(429);
    expect((await checkDomainId(d, ID, "ip", new Date(now.getTime() + 60_000))).status).toBe(200);
  });
});

describe("signIn", () => {
  it("signs in with the right password and makes a 12-hour session", async () => {
    const d = deps();
    const r = await signIn(d, { domainId: "ag12345", password: PASSWORD, next: "/ledger?x=1" }, meta);
    if (r.status !== 200) throw new Error(`expected 200, got ${r.status}`);
    expect(r.next).toBe("/ledger?x=1");
    expect(looksLikeSession(r.cookie)).toBe(true);
    expect(r.session).toEqual({
      hash: hashSession(r.cookie), domainId: ID, name: "ann lee",
      createdAt: now, checkedAt: now, expiresAt: new Date(now.getTime() + 12 * 3600_000),
      pwdChangedAt: changedAt, ip: "10.0.0.1", userAgent: "vitest", floor: null,
    });
    expect(d.created).toEqual([r.session]);
  });

  it("sends people only to a path on this site", async () => {
    const r = await signIn(deps(), { domainId: ID, password: PASSWORD, next: "//evil.example" }, meta);
    expect(r.status === 200 && r.next).toBe("/console");
  });

  it("sends people with no page asked for to their role's first tab", async () => {
    const r = await signIn(deps(), { domainId: ID, password: PASSWORD }, meta);
    expect(r.status === 200 && r.next).toBe("/my-view");
  });

  it("answers 401 with the wrong-password text", async () => {
    expect(await signIn(deps(), { domainId: ID, password: "nope" }, meta)).toEqual({ status: 401, error: WRONG });
  });

  it("answers 423 with the minutes left while locked", async () => {
    const cgs = seed({ lockedUntil: new Date(now.getTime() + 4.5 * 60_000) });
    expect(await signIn(deps({ cgs }), { domainId: ID, password: PASSWORD }, meta))
      .toEqual({ status: 423, error: "Too many wrong passwords. Try again in 5 minute(s)." });
  });

  it("answers 403 with the temporary text for a password that must be changed", async () => {
    const cgs = seed({ mustChangePassword: true });
    expect(await signIn(deps({ cgs }), { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 403, error: TEMPORARY });
  });

  it("answers 404 for an unknown or malformed ID", async () => {
    expect(await signIn(deps(), { domainId: "AG00000", password: PASSWORD }, meta)).toEqual({ status: 404, error: UNKNOWN });
    expect(await signIn(deps(), { domainId: "nope", password: PASSWORD }, meta)).toEqual({ status: 404, error: UNKNOWN });
  });

  it("answers 404 for an ID not on the floor and not listed without asking CGSAuth", async () => {
    const cgs = seed();
    const calls = (["associate", "credential", "throttle", "addFailure", "lock", "audit"] as const).map(m => vi.spyOn(cgs, m));
    const d = deps({ cgs, floors: () => one(otherFloor) });
    expect(await signIn(d, { domainId: ID, password: "nope" }, meta)).toEqual({ status: 404, error: UNKNOWN });
    expect(await signIn(d, { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 404, error: UNKNOWN });
    for (const c of calls) expect(c).not.toHaveBeenCalled();
    expect(cgs.events).toEqual([]);
    expect(cgs.throttles.size).toBe(0);
    expect(d.created).toEqual([]);
  });

  it("answers 404 for the right password when the person leaves the floor while CGSAuth answers", async () => {
    let calls = 0;
    // On the floor for the check before the password, gone by the check after it.
    const d = deps({ floors: () => one(calls++ === 0 ? floor : otherFloor) });
    expect(await signIn(d, { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 404, error: UNKNOWN });
    expect(d.created).toEqual([]);
  });

  it("answers 503 with the starting text while the floor is not loaded, without asking CGSAuth", async () => {
    const cgs = seed();
    const verify = vi.spyOn(cgs, "credential");
    expect(await signIn(deps({ cgs, floors: () => one(null) }), { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 503, error: STARTING });
    expect(verify).not.toHaveBeenCalled();
    expect(cgs.events).toEqual([]);
  });

  it("checks a listed Admin's password while the floor is not loaded", async () => {
    const cgs = seed();
    const verify = vi.spyOn(cgs, "credential");
    const r = await signIn(deps({ cgs, floors: () => one(null) }), { domainId: ADMIN, password: "nope" }, meta);
    // The Admin has no credential in the seed: CGSAuth was asked and said unknown.
    expect(verify).toHaveBeenCalledWith(ADMIN);
    expect(r).toEqual({ status: 404, error: UNKNOWN });
  });

  it("answers 429 on the 11th attempt in a minute and audits it", async () => {
    const cgs = seed();
    const d = deps({ cgs });
    for (let i = 0; i < 10; i++) expect((await signIn(d, { domainId: ID, password: "nope" }, meta)).status).not.toBe(429);
    // Ten wrong passwords lock the account; the limiter still answers first.
    const r = await signIn(d, { domainId: ID, password: PASSWORD }, meta);
    expect(r.status).toBe(429);
    expect(cgs.events.at(-1)).toEqual({ domainId: ID, outcome: "rate_limited", ip: "10.0.0.1", userAgent: "vitest" });
  });

  it("answers 429 on the 21st attempt at one Domain ID however many IPs it comes from, and audits it", async () => {
    const cgs = seed();
    const d = deps({ cgs });
    for (let i = 0; i < 20; i++) {
      expect((await signIn(d, { domainId: ID, password: "nope" }, { ...meta, ip: `10.0.1.${i}` })).status).not.toBe(429);
    }
    const r = await signIn(d, { domainId: ID, password: PASSWORD }, { ...meta, ip: "10.0.1.99" });
    expect(r.status).toBe(429);
    expect(cgs.events.at(-1)).toEqual({ domainId: ID, outcome: "rate_limited", ip: "10.0.1.99", userAgent: "vitest" });
  });

  it("counts a Domain ID however it is typed in one bucket", async () => {
    const d = deps();
    for (let i = 0; i < 10; i++) await signIn(d, { domainId: "ag12345", password: "nope" }, { ...meta, ip: `10.0.2.${i}` });
    for (let i = 0; i < 10; i++) await signIn(d, { domainId: " AG12345\n", password: "nope" }, { ...meta, ip: `10.0.3.${i}` });
    expect((await signIn(d, { domainId: "Ag12345", password: PASSWORD }, { ...meta, ip: "10.0.4.1" })).status).toBe(429);
  });

  it("answers 503 with the unavailable text when CGSAuth is unset, down, or the store fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await signIn(deps({ cgs: null }), { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 503, error: UNAVAILABLE });
    const cgs = seed();
    cgs.down = true;
    expect(await signIn(deps({ cgs }), { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 503, error: UNAVAILABLE });
    const store = { createSession: vi.fn(async () => { throw new Error("database is down"); }) };
    expect(await signIn(deps({ store }), { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 503, error: UNAVAILABLE });
  });

  it("never puts the password in what it logs", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = seed();
    cgs.down = true;
    await signIn(deps({ cgs }), { domainId: ID, password: PASSWORD }, meta);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).not.toContain(PASSWORD);
  });
});

describe("across orgs", () => {
  const specialtyFloor: Floor = { ...floor };
  const two = (gbd: Floor | null) => () => [
    { org: "gbd" as const, floor: gbd },
    { org: "specialty" as const, floor: specialtyFloor },
  ];

  it("lets an agent only on specialty sign in while gbd is not ready", async () => {
    const d = deps({ floors: two(null) });
    expect(await checkDomainId(d, ID, "ip", now)).toEqual({ status: 200, domainId: ID, initials: "AG" });
    const r = await signIn(d, { domainId: ID, password: PASSWORD }, meta);
    expect(r.status).toBe(200);
  });

  it("answers 503 starting for a person on no ready org while gbd is not loaded, before CGSAuth", async () => {
    const cgs = seed();
    const verify = vi.spyOn(cgs, "credential");
    const d = deps({ cgs, floors: () => [{ org: "gbd" as const, floor: null }, { org: "specialty" as const, floor: otherFloor }] });
    expect(await checkDomainId(d, ID, "ip", now)).toEqual({ status: 503, error: STARTING });
    expect(await signIn(d, { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 503, error: STARTING });
    expect(verify).not.toHaveBeenCalled();
  });

  it("answers 404 unknown for a person on no org when every org is ready", async () => {
    const d = deps({ floors: () => [{ org: "gbd" as const, floor: otherFloor }, { org: "specialty" as const, floor: otherFloor }] });
    expect(await checkDomainId(d, ID, "ip", now)).toEqual({ status: 404, error: UNKNOWN });
    expect(await signIn(d, { domainId: ID, password: PASSWORD }, meta)).toEqual({ status: 404, error: UNKNOWN });
    expect(d.created).toEqual([]);
  });
});
