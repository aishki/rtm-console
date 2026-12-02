import { describe, expect, it, vi } from "vitest";
import type { SessionRow } from "@/lib/store/store";
import type { Floor } from "@/lib/engine/scope";
import { fakeCgsAuth } from "./cgsauth.fake";
import { RECHECK_MS, hashSession, looksLikeSession, newSessionValue, recheck, resolveSession } from "./sessions";

const ID = "AG12345";
const t0 = new Date("2030-01-01T08:00:00Z");
const changedAt = new Date("2029-06-01T00:00:00Z");
const associate = { domainId: ID, firstName: "Test", lastName: "Agent" };
const row = (over: Partial<SessionRow> = {}): SessionRow => ({
  hash: "h1", domainId: ID, name: "Test Agent",
  createdAt: t0, expiresAt: new Date(t0.getTime() + 12 * 3600_000), checkedAt: t0,
  pwdChangedAt: changedAt, ip: "10.0.0.1", userAgent: "vitest", ...over,
});
const cgsWith = (passwordChangedAt: Date | null = changedAt, active = true) =>
  fakeCgsAuth({
    associates: active ? [associate] : [],
    credentials: { [ID]: { hash: "x", passwordChangedAt, mustChangePassword: false } },
  });
const due = new Date(t0.getTime() + RECHECK_MS);

describe("looksLikeSession", () => {
  it("accepts 43 base64url characters", () => {
    expect(looksLikeSession("A".repeat(43))).toBe(true);
    expect(looksLikeSession("abcXYZ019-_".padEnd(43, "q"))).toBe(true);
    expect(looksLikeSession(newSessionValue())).toBe(true);
  });
  it("refuses anything else", () => {
    expect(looksLikeSession(undefined)).toBe(false);
    expect(looksLikeSession("")).toBe(false);
    expect(looksLikeSession("A".repeat(42))).toBe(false);
    expect(looksLikeSession("A".repeat(44))).toBe(false);
    expect(looksLikeSession("A".repeat(42) + "=")).toBe(false);
    expect(looksLikeSession("A".repeat(42) + "+")).toBe(false);
    expect(looksLikeSession("A".repeat(42) + "/")).toBe(false);
  });
});

describe("newSessionValue / hashSession", () => {
  it("makes a fresh value each time and hashes it to hex SHA-256", () => {
    expect(newSessionValue()).not.toBe(newSessionValue());
    const h = hashSession("A".repeat(43));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSession("A".repeat(43))).toBe(h);
    expect(hashSession("B".repeat(43))).not.toBe(h);
  });
});

describe("recheck", () => {
  it("keeps without asking CGSAuth inside the interval", async () => {
    const cgs = cgsWith();
    cgs.down = true; // would throw if asked
    const spy = vi.spyOn(cgs, "associate");
    expect(await recheck(cgs, row(), new Date(due.getTime() - 1))).toBe("keep");
    expect(spy).not.toHaveBeenCalled();
  });
  it("keeps when CGSAuth is not configured", async () => {
    expect(await recheck(null, row(), due)).toBe("keep");
  });
  it("keeps when CGSAuth throws (fail open), with one warning that names no one", async () => {
    const cgs = cgsWith();
    cgs.down = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await recheck(cgs, row(), due)).toBe("keep");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain(ID);
    warn.mockRestore();
  });
  it("keeps when the associate is active and the password stamp is unchanged", async () => {
    expect(await recheck(cgsWith(new Date(changedAt.getTime())), row(), due)).toBe("keep");
  });
  it("keeps when both stamps are null", async () => {
    expect(await recheck(cgsWith(null), row({ pwdChangedAt: null }), due)).toBe("keep");
  });
  it("ends when the associate is gone, inactive or disabled", async () => {
    expect(await recheck(cgsWith(changedAt, false), row(), due)).toBe("end");
  });
  it("ends when the credential is gone", async () => {
    const cgs = fakeCgsAuth({ associates: [associate] });
    expect(await recheck(cgs, row(), due)).toBe("end");
  });
  it("ends when the password changed", async () => {
    expect(await recheck(cgsWith(new Date(changedAt.getTime() + 1)), row(), due)).toBe("end");
  });
  it("ends when one stamp is null and the other is not", async () => {
    expect(await recheck(cgsWith(null), row(), due)).toBe("end");
    expect(await recheck(cgsWith(changedAt), row({ pwdChangedAt: null }), due)).toBe("end");
  });
});

describe("resolveSession", () => {
  const floor: Floor = {
    org: [],
    agents: [{ id: 0, uid: "u-ann", name: "Agent, Ann - AG12345" } as Floor["agents"][number]],
    people: {},
  };
  const lists = { admins: new Set(["AG99999"]), seniors: new Set<string>() };
  const deps = (over: Partial<Parameters<typeof resolveSession>[1]> = {}) => {
    const sessions = { sessionChecked: vi.fn(async () => {}), deleteSession: vi.fn(async () => [] as string[]) };
    return { cgs: cgsWith(), sessions, floor, lists, viewAs: true, viewCookie: null, ...over };
  };

  it("names the person from the floor and views as themselves", async () => {
    const d = deps();
    const r = await resolveSession(row(), d, t0);
    expect(r).toEqual({
      me: { domainId: ID, name: "Test Agent", role: "agent", who: "u-ann" },
      view: { role: "agent", who: "u-ann" },
    });
    expect(d.sessions.sessionChecked).not.toHaveBeenCalled();
  });
  it("marks the session checked once the interval has passed", async () => {
    const d = deps();
    await resolveSession(row(), d, due);
    expect(d.sessions.sessionChecked).toHaveBeenCalledWith("h1", due);
  });
  it("marks it checked even when CGSAuth is down (fail open)", async () => {
    const cgs = cgsWith();
    cgs.down = true;
    const d = deps({ cgs });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await resolveSession(row(), d, due)).not.toBeNull();
    warn.mockRestore();
    expect(d.sessions.sessionChecked).toHaveBeenCalledWith("h1", due);
  });
  it("ends the session: deletes it and answers null", async () => {
    const d = deps({ cgs: cgsWith(changedAt, false) });
    expect(await resolveSession(row(), d, due)).toBeNull();
    expect(d.sessions.deleteSession).toHaveBeenCalledWith("h1");
    expect(d.sessions.sessionChecked).not.toHaveBeenCalled();
  });
  it("hands the push endpoints of an ended session to onEnded", async () => {
    const onEnded = vi.fn();
    const sessions = { sessionChecked: vi.fn(async () => {}), deleteSession: vi.fn(async () => ["https://fcm.googleapis.com/x"]) };
    const d = deps({ cgs: cgsWith(changedAt, false), onEnded, sessions });
    expect(await resolveSession(row(), d, due)).toBeNull();
    expect(onEnded).toHaveBeenCalledWith(["https://fcm.googleapis.com/x"]);
  });
  it("is starting while the floor is empty", async () => {
    expect(await resolveSession(row(), deps({ floor: null }), t0)).toEqual({ denied: "starting" });
  });
  it("has no access when the Domain ID is not on the floor", async () => {
    const d = deps();
    expect(await resolveSession(row({ domainId: "AG54321" }), d, t0)).toEqual({ denied: "no-access" });
    expect(d.sessions.deleteSession).not.toHaveBeenCalled();
  });
  it("lets an Admin view as someone else when View as is on", async () => {
    const view = { role: "tl" as const, who: "u-tl" };
    const r = await resolveSession(row({ domainId: "AG99999" }), deps({ floor: null, viewCookie: view }), t0);
    expect(r).toEqual({ me: { domainId: "AG99999", name: "Test Agent", role: "admin", who: null }, view });
  });
  it("ignores the view cookie when View as is off", async () => {
    const r = await resolveSession(row({ domainId: "AG99999" }), deps({ viewAs: false, viewCookie: { role: "tl", who: "u-tl" } }), t0);
    expect(r && "view" in r && r.view).toEqual({ role: "admin", who: null });
  });
  it("ignores the view cookie for anyone but an Admin", async () => {
    const r = await resolveSession(row(), deps({ viewCookie: { role: "admin", who: null } }), t0);
    expect(r && "view" in r && r.view).toEqual({ role: "agent", who: "u-ann" });
  });
});
