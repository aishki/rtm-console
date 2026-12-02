import bcrypt from "bcryptjs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeCgsAuth } from "./cgsauth.fake";
import { verifyPassword } from "./password";

const ID = "AG12345";
const meta = { ip: "10.0.0.1", userAgent: "vitest" };
const now = new Date("2030-01-01T12:00:00Z");
const associate = { domainId: ID, firstName: "Test", lastName: "Agent" };
const changedAt = new Date("2029-06-01T00:00:00Z");
const DUMMY = "$2a$10$AUPN2PR4rIjPzY3cqxIxuOi8KkGa2wMa0F09U2znbJidfxh/12ju.";
let hash: string;

beforeAll(async () => { hash = await bcrypt.hash("right-pass", 4); });
afterEach(() => vi.restoreAllMocks());

type Throttle = { passwordFailures: number; lockedUntil: Date | null };
const seed = (over: { mustChangePassword?: boolean; throttle?: Throttle; associates?: typeof associate[] } = {}) =>
  fakeCgsAuth({
    associates: over.associates ?? [associate],
    credentials: { [ID]: { hash, passwordChangedAt: changedAt, mustChangePassword: over.mustChangePassword ?? false } },
    throttles: over.throttle ? { [ID]: over.throttle } : undefined,
  });

describe("verifyPassword", () => {
  it("accepts the right password, audits success and clears the throttle", async () => {
    const cgs = seed({ throttle: { passwordFailures: 3, lockedUntil: null } });
    const r = await verifyPassword(cgs, ID, "right-pass", meta, now);
    expect(r).toEqual({ ok: true, associate, passwordChangedAt: changedAt });
    expect(cgs.events).toEqual([{ domainId: ID, outcome: "success", ...meta }]);
    expect(cgs.throttles.get(ID)).toEqual({ passwordFailures: 0, lockedUntil: null });
  });

  it("rejects a wrong password, audits it and counts it", async () => {
    const cgs = seed();
    expect(await verifyPassword(cgs, ID, "nope", meta, now)).toEqual({ ok: false, reason: "wrong" });
    expect(cgs.events).toEqual([{ domainId: ID, outcome: "bad_password", ...meta }]);
    expect(cgs.throttles.get(ID)?.passwordFailures).toBe(1);
  });

  it("locks for 15 minutes on the 10th wrong password", async () => {
    const cgs = seed({ throttle: { passwordFailures: 9, lockedUntil: null } });
    expect(await verifyPassword(cgs, ID, "nope", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 15 });
    expect(cgs.events).toEqual([{ domainId: ID, outcome: "bad_password", ...meta }]);
    expect(cgs.throttles.get(ID)).toEqual({ passwordFailures: 0, lockedUntil: new Date(now.getTime() + 15 * 60_000) });
  });

  it("still answers locked 15 when the lock write fails on the 10th wrong password", async () => {
    const cgs = seed({ throttle: { passwordFailures: 9, lockedUntil: null } });
    cgs.lockFails = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verifyPassword(cgs, ID, "nope", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 15 });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).not.toContain(ID);
    expect(cgs.throttles.get(ID)?.passwordFailures).toBe(10);
  });

  it("stays locked, without comparing, when the count is at the limit and no lock exists, and retries the lock", async () => {
    const cgs = seed({ throttle: { passwordFailures: 10, lockedUntil: null } });
    cgs.lockFails = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const compare = vi.spyOn(bcrypt, "compare");
    const lock = vi.spyOn(cgs, "lock");
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 15 });
    expect(compare).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledWith(ID, new Date(now.getTime() + 15 * 60_000));
    expect(cgs.events).toEqual([{ domainId: ID, outcome: "password_locked", ...meta }]);
    cgs.lockFails = false;
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 15 });
    expect(cgs.throttles.get(ID)).toEqual({ passwordFailures: 0, lockedUntil: new Date(now.getTime() + 15 * 60_000) });
  });

  it("shows at most 15 minutes for a far-future lock", async () => {
    const cgs = seed({ throttle: { passwordFailures: 0, lockedUntil: new Date("9999-12-31T00:00:00Z") } });
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 15 });
  });

  it("keeps the locked answer when the password_locked audit throws", async () => {
    const cgs = seed({ throttle: { passwordFailures: 0, lockedUntil: new Date(now.getTime() + 60_000) } });
    cgs.audit = async () => { throw new Error("write refused"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 1 });
  });

  it("stays locked without comparing or counting while the lock is in the future", async () => {
    const cgs = seed({ throttle: { passwordFailures: 2, lockedUntil: new Date(now.getTime() + 4 * 60_000 + 1000) } });
    const compare = vi.spyOn(bcrypt, "compare");
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "locked", minutes: 5 });
    expect(compare).not.toHaveBeenCalled();
    expect(cgs.events).toEqual([{ domainId: ID, outcome: "password_locked", ...meta }]);
    expect(cgs.throttles.get(ID)?.passwordFailures).toBe(2);
  });

  it("treats an expired lock like no lock", async () => {
    const cgs = seed({ throttle: { passwordFailures: 0, lockedUntil: new Date(now.getTime() - 1000) } });
    expect((await verifyPassword(cgs, ID, "right-pass", meta, now)).ok).toBe(true);
  });

  it("answers unknown for no credential, still compares once, and writes nothing", async () => {
    const cgs = fakeCgsAuth({ associates: [associate] });
    const compare = vi.spyOn(bcrypt, "compare");
    expect(await verifyPassword(cgs, ID, "whatever", meta, now)).toEqual({ ok: false, reason: "unknown" });
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare.mock.calls[0][1]).toBe(DUMMY);
    expect(cgs.events).toEqual([]);
    expect(cgs.throttles.size).toBe(0);
  });

  it("answers unknown for a Domain ID that is not normalised, without calling CGSAuth", async () => {
    const cgs = seed();
    cgs.down = true;
    expect(await verifyPassword(cgs, "ag12345", "right-pass", meta, now)).toEqual({ ok: false, reason: "unknown" });
  });

  it("answers unknown when the associate is not active", async () => {
    const cgs = seed({ associates: [], throttle: { passwordFailures: 3, lockedUntil: null } });
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "unknown" });
    expect(cgs.events).toEqual([]);
    expect(cgs.throttles.get(ID)?.passwordFailures).toBe(3);
  });

  it("answers temporary for a temporary password: clears the throttle, no success event", async () => {
    const cgs = seed({ mustChangePassword: true, throttle: { passwordFailures: 4, lockedUntil: null } });
    expect(await verifyPassword(cgs, ID, "right-pass", meta, now)).toEqual({ ok: false, reason: "temporary" });
    expect(cgs.events).toEqual([]);
    expect(cgs.throttles.get(ID)).toEqual({ passwordFailures: 0, lockedUntil: null });
  });

  it("ignores a failing audit write and logs one line without the password", async () => {
    const cgs = seed();
    cgs.audit = async () => { throw new Error("write refused"); };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await verifyPassword(cgs, ID, "right-pass", meta, now)).ok).toBe(true);
    expect(await verifyPassword(cgs, ID, "wrong-pass", meta, now)).toEqual({ ok: false, reason: "wrong" });
    expect(err).toHaveBeenCalledTimes(2);
    for (const c of err.mock.calls) expect(String(c[0])).not.toContain("-pass");
  });

  it("lets other CGSAuth failures propagate", async () => {
    const cgs = seed();
    cgs.down = true;
    await expect(verifyPassword(cgs, ID, "right-pass", meta, now)).rejects.toThrow("CGSAuth is down");
  });
});
