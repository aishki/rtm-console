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
  pwdChangedAt: changedAt, ip: "10.0.0.1", userAgent: "vitest", floor: null, ...over,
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
  const lists = { admins: new Set(["AG99999"]), seniors: new Set<string>(), mgrs: new Set<string>(), tls: new Set<string>(), agents: new Set([ID]), devs: new Set<string>() };
  const withDevs = (...devs: string[]) => ({ ...lists, devs: new Set(devs) });
  const ann = [{ org: "commercial" as const, role: "agent" as const, who: "u-ann" }];
  const allOrgs = (role: "admin" | "senior") => (["commercial", "gbd", "specialty", "ingenio", "caremore"] as const).map(org => ({ org, role, who: null }));
  const sessionsWith = (setSessionFloor: () => Promise<void> = async () => {}, deleted: string[] = []) => ({
    sessionChecked: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => deleted),
    setSessionFloor: vi.fn(setSessionFloor),
  });
  const deps = (over: Partial<Parameters<typeof resolveSession>[1]> = {}) => ({
    cgs: cgsWith(), sessions: sessionsWith(), floors: [{ org: "commercial" as const, floor }], privateExists: () => false,
    lists, viewCookie: null, ...over,
  });

  it("names the person from the floor and views as themselves", async () => {
    const d = deps();
    const r = await resolveSession(row(), d, t0);
    expect(r).toEqual({
      me: { domainId: ID, name: "Test Agent", role: "agent", who: "u-ann", org: "commercial" },
      view: { role: "agent", who: "u-ann" },
      floor: "commercial",
      orgs: ann,
    });
    expect(d.sessions.sessionChecked).not.toHaveBeenCalled();
    expect(d.sessions.setSessionFloor).not.toHaveBeenCalled();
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
    const d = deps({ cgs: cgsWith(changedAt, false), onEnded, sessions: sessionsWith(undefined, ["https://fcm.googleapis.com/x"]) });
    expect(await resolveSession(row(), d, due)).toBeNull();
    expect(onEnded).toHaveBeenCalledWith(["https://fcm.googleapis.com/x"]);
  });
  it("is starting while the floor is empty", async () => {
    expect(await resolveSession(row(), deps({ floors: [{ org: "commercial", floor: null }] }), t0)).toEqual({ denied: "starting" });
  });
  it("has no access when the Domain ID is not on the floor", async () => {
    const d = deps();
    expect(await resolveSession(row({ domainId: "AG54321" }), d, t0)).toEqual({ denied: "no-access" });
    expect(d.sessions.deleteSession).not.toHaveBeenCalled();
  });
  it("has no access when no org is connected and the Domain ID is not listed", async () => {
    expect(await resolveSession(row(), deps({ floors: [] }), t0)).toEqual({ denied: "no-access" });
  });
  it("lets a developer who is an Admin view as someone else", async () => {
    const view = { role: "tl" as const, who: "u-tl" };
    const r = await resolveSession(row({ domainId: "AG99999" }), deps({ floors: [], viewCookie: view, lists: withDevs("AG99999") }), t0);
    expect(r).toEqual({
      me: { domainId: "AG99999", name: "Test Agent", role: "admin", who: null, org: "commercial" },
      view, floor: "commercial", orgs: allOrgs("admin"),
    });
  });
  it("lets a developer view as someone else whatever their own role", async () => {
    const view = { role: "admin" as const, who: null };
    const r = await resolveSession(row(), deps({ viewCookie: view, lists: withDevs(ID) }), t0);
    expect(r).toEqual({
      me: { domainId: ID, name: "Test Agent", role: "agent", who: "u-ann", org: "commercial" },
      view, floor: "commercial", orgs: ann,
    });
  });
  it("ignores the view cookie for an Admin who is not a developer", async () => {
    const r = await resolveSession(row({ domainId: "AG99999" }), deps({ viewCookie: { role: "tl", who: "u-tl" } }), t0);
    expect(r && "view" in r && r.view).toEqual({ role: "admin", who: null });
  });
  it("ignores the view cookie for anyone not a developer", async () => {
    const r = await resolveSession(row(), deps({ viewCookie: { role: "admin", who: null }, lists: withDevs("AG99999") }), t0);
    expect(r && "view" in r && r.view).toEqual({ role: "agent", who: "u-ann" });
  });

  describe("the floor being viewed", () => {
    // AG12345 is a Team Lead on GBD and an agent on Specialty.
    const tlFloor: Floor = {
      org: [],
      agents: [{ id: 0, uid: "g-ag", name: "Lee, Al - AG10001" } as Floor["agents"][number]],
      people: { "g-ag": { name: "Lee, Al - AG10001", supervisor: "g-tl" }, "g-tl": { name: "Agent, Ann - AG12345", supervisor: null } },
    };
    const agentFloor: Floor = {
      org: [],
      agents: [{ id: 0, uid: "s-ag", name: "Agent, Ann - AG12345" } as Floor["agents"][number]],
      people: { "s-ag": { name: "Agent, Ann - AG12345", supervisor: "s-tl" }, "s-tl": { name: "Kim, Di - AG60006", supervisor: null } },
    };
    const floors = [{ org: "gbd" as const, floor: tlFloor }, { org: "specialty" as const, floor: agentFloor }];
    // In rtmteamleads: a Team Lead on every floor they are found on, whatever Genesys says; the uid follows the floor.
    const asTl = { ...lists, agents: new Set<string>(), tls: new Set([ID]) };
    const both = [{ org: "gbd", role: "tl", who: "g-tl" }, { org: "specialty", role: "tl", who: "s-ag" }];

    it("the group's role holds on every floor; the uid follows the floor being viewed", async () => {
      const r = await resolveSession(row({ floor: "specialty" }), deps({ floors, lists: asTl }), t0);
      expect(r).toEqual({
        me: { domainId: ID, name: "Test Agent", role: "tl", who: "s-ag", org: "specialty" },
        view: { role: "tl", who: "s-ag" },
        floor: "specialty",
        orgs: both,
      });
      const gbd = await resolveSession(row({ floor: "gbd" }), deps({ floors, lists: asTl }), t0);
      expect(gbd && "me" in gbd && gbd.me).toEqual({ domainId: ID, name: "Test Agent", role: "tl", who: "g-tl", org: "gbd" });
    });
    it("opens on the first org in ORGS order when nothing is chosen", async () => {
      const r = await resolveSession(row(), deps({ floors, lists: asTl }), t0);
      expect(r && "floor" in r && r.floor).toBe("gbd");
    });
    it("falls back to the default org for an org they left, and keeps the choice", async () => {
      const d = deps({ floors, lists: asTl });
      const r = await resolveSession(row({ floor: "commercial" }), d, t0);
      expect(r && "me" in r && r.me).toMatchObject({ role: "tl", org: "gbd" });
      expect(r && "floor" in r && r.floor).toBe("gbd");
      expect(d.sessions.setSessionFloor).not.toHaveBeenCalled();
    });
    it("ends access for someone taken out of every group: their next request has no access", async () => {
      expect(await resolveSession(row(), deps({ floors, lists: { ...lists, agents: new Set<string>() } }), t0)).toEqual({ denied: "no-access" });
    });
    it("a listed admin with no floors opens on commercial, on every org", async () => {
      const r = await resolveSession(row({ domainId: "AG99999" }), deps({ floors: [] }), t0);
      expect(r).toMatchObject({ floor: "commercial", orgs: allOrgs("admin") });
    });
    it("a developer's simulator (here an Admin who is in rtmdevs): the listed role, no person, no org", async () => {
      const d = deps({ privateExists: k => k === "sim", lists: withDevs("AG99999") });
      const r = await resolveSession(row({ domainId: "AG99999", floor: "sim" }), d, t0);
      expect(r).toEqual({
        me: { domainId: "AG99999", name: "Test Agent", role: "admin", who: null, org: null },
        view: { role: "admin", who: null }, floor: "sim", orgs: allOrgs("admin"),
      });
      expect(d.sessions.setSessionFloor).not.toHaveBeenCalled();
    });
    it("an Admin who is not a developer never stays on a private floor: the default org, and the choice is reset", async () => {
      const d = deps({ privateExists: () => true });
      const r = await resolveSession(row({ domainId: "AG99999", floor: "sim" }), d, t0);
      expect(r && "floor" in r && r.floor).toBe("commercial");
      expect(d.sessions.setSessionFloor).toHaveBeenCalledWith("h1", null);
    });
    it("a private floor that is gone falls back to the default org and resets the choice", async () => {
      const d = deps({ lists: withDevs("AG99999") });
      const r = await resolveSession(row({ domainId: "AG99999", floor: "demo" }), d, t0);
      expect(r && "floor" in r && r.floor).toBe("commercial");
      expect(d.sessions.setSessionFloor).toHaveBeenCalledWith("h1", null);
    });
    it("a failed reset is logged, naming no one, and does not deny the request", async () => {
      const sessions = sessionsWith(async () => { throw new Error("database is down"); });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const r = await resolveSession(row({ domainId: "AG99999", floor: "sim" }), deps({ sessions }), t0);
      expect(r && "floor" in r && r.floor).toBe("commercial");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).not.toContain("AG99999");
      warn.mockRestore();
    });
    it("never keeps sim for someone who is not an Admin", async () => {
      const d = deps({ floors, privateExists: () => true });
      const r = await resolveSession(row({ floor: "sim" }), d, t0);
      expect(r && "floor" in r && r.floor).toBe("gbd");
      expect(d.sessions.setSessionFloor).toHaveBeenCalledWith("h1", null);
    });
  });
});
