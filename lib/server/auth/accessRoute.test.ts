import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCESS_LOCKED_TEXT, APPLY_UNCERTAIN_TEXT, CHANGE_UNREACHABLE_TEXT, LAST_ADMIN_TEXT, LOG_FAILED_TEXT, VIEW_UNREACHABLE_TEXT, NOT_ASSOCIATE_TEXT, DEVS_ONLY_TEXT, SETTINGS_TEXT,
  type AccessView, accessCopy, accessRequest, accessView, changeAccess, refreshAccess,
} from "./access";
import type { AccessRole } from "./cgsone";
import { fakeCgsOne } from "./cgsone.fake";
import { fakeCgsAuth } from "./cgsauth.fake";
import { fallbackAdmins } from "./fallback";
import { accessLock } from "./accessLock";
import type { Me } from "./sessions";
import type { Role } from "@/lib/types";

vi.mock("./fallback", () => ({ fallbackAdmins: vi.fn() }));
vi.mock("./accessLock", () => ({ accessLock: vi.fn() }));
const setLock = (locked: boolean, ...managers: string[]) => vi.mocked(accessLock).mockReturnValue({ locked, managers: new Set(managers) });

const g = globalThis as unknown as { __accessCopy?: { timer?: ReturnType<typeof setInterval> }; __accessQueue?: Promise<unknown> };
const reset = () => { clearInterval(g.__accessCopy?.timer); delete g.__accessCopy; delete g.__accessQueue; };

const FALLBACK = "AG00001";
const setFallback = (...ids: string[]) => vi.mocked(fallbackAdmins).mockReturnValue(new Set(ids));

const me = (domainId = "AG11111", role: Role = "admin", who: string | null = null): Me => ({ domainId, name: "Test Admin", role, who, org: null });

const people = () => fakeCgsAuth({
  associates: [
    { domainId: "AG11111", firstName: "Ada", lastName: "One" },
    { domainId: "AG22222", firstName: "Ben", lastName: "Two" },
    { domainId: "AG33333", firstName: "Cy", lastName: "Three" },
    { domainId: FALLBACK, firstName: "Fay", lastName: "Back" },
  ],
});

const ok = (r: Awaited<ReturnType<typeof changeAccess>>): AccessView => {
  if (r.status !== 200) throw new Error(`expected 200, got ${r.status} ${r.error}`);
  return r.lists;
};

beforeEach(() => { reset(); setFallback(FALLBACK); setLock(false); });
afterEach(() => { reset(); vi.restoreAllMocks(); });

describe("changing access", () => {
  it("grants an active associate, logs it, refreshes the copy and answers the updated lists", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    const lists = ok(await changeAccess("grant", "senior", " ag33333 ", me(), { cgs, cgsAuth: people() }));
    expect(cgs.log).toHaveLength(1);
    expect(cgs.log[0]).toMatchObject({ action: "grant", role: "rtmseniors", targetDomainId: "AG33333", approvedBy: "AG11111" });
    expect([...accessCopy().seniors]).toEqual(["AG33333"]);
    expect(lists.seniors).toEqual([{ domainId: "AG33333", name: "Cy Three", source: "cgsone" }]);
    expect(lists.history[0]).toMatchObject({ action: "grant", role: "senior", targetDomainId: "AG33333", targetName: "Cy Three", approvedBy: "AG11111", approvedByName: "Ada One" });
  });

  it("grant needs an active CGSAuth associate", async () => {
    const cgs = fakeCgsOne();
    expect(await changeAccess("grant", "admin", "AG44444", me(), { cgs, cgsAuth: people() })).toEqual({ status: 404, error: NOT_ASSOCIATE_TEXT });
    expect(cgs.log).toHaveLength(0);
    expect(cgs.stored.admin).toEqual([]);
  });

  it("grant of a member is 409", async () => {
    const cgs = fakeCgsOne({ admins: ["ag22222 "] });
    const r = await changeAccess("grant", "admin", "AG22222", me(), { cgs, cgsAuth: people() });
    expect(r.status).toBe(409);
    expect(cgs.log).toHaveLength(0);
  });

  it("an invalid Domain ID or role is 400", async () => {
    const cgs = fakeCgsOne();
    expect((await changeAccess("grant", "admin", "nobody", me(), { cgs, cgsAuth: people() })).status).toBe(400);
    expect((await changeAccess("grant", "admin", 12345, me(), { cgs, cgsAuth: people() })).status).toBe(400);
    expect((await changeAccess("grant", "boss" as AccessRole, "AG22222", me(), { cgs, cgsAuth: people() })).status).toBe(400);
    expect((await changeAccess("revoke", "constructor" as AccessRole, "AG22222", me(), { cgs, cgsAuth: people() })).status).toBe(400);
    expect(cgs.log).toHaveLength(0);
  });

  it("revoke of a fallback Admin is 403", async () => {
    const cgs = fakeCgsOne({ admins: [FALLBACK, "AG11111"] });
    const r = await changeAccess("revoke", "admin", FALLBACK.toLowerCase(), me(), { cgs, cgsAuth: people() });
    expect(r.status).toBe(403);
    expect(cgs.log).toHaveLength(0);
  });

  it("revoke of a non-member is 404", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    const r = await changeAccess("revoke", "senior", "AG22222", me(), { cgs, cgsAuth: people() });
    expect(r.status).toBe(404);
    expect(cgs.log).toHaveLength(0);
  });

  it("refuses to remove the last Admin when no fallback is set", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG22222"] });
    expect(await changeAccess("revoke", "admin", "AG22222", me(), { cgs, cgsAuth: people() })).toEqual({ status: 409, error: LAST_ADMIN_TEXT });
    expect(cgs.stored.admin).toEqual(["AG22222"]);
    expect(cgs.log).toHaveLength(0);
  });

  it("removes the last CGSONE Admin while a fallback remains", async () => {
    const cgs = fakeCgsOne({ admins: ["AG22222"] });
    const lists = ok(await changeAccess("revoke", "admin", "AG22222", me(FALLBACK), { cgs, cgsAuth: people() }));
    expect(lists.admins).toEqual([{ domainId: FALLBACK, name: "Fay Back", source: "settings" }]);
  });

  it("last-Admin check reads fresh", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"] });
    await refreshAccess(cgs);
    expect(accessCopy().admins.size).toBe(2);
    // Another Admin was removed a moment ago elsewhere: the cache still says two.
    cgs.stored.admin = ["AG22222"];
    expect(await changeAccess("revoke", "admin", "AG22222", me("AG22222"), { cgs, cgsAuth: people() })).toEqual({ status: 409, error: LAST_ADMIN_TEXT });
    expect(cgs.stored.admin).toEqual(["AG22222"]);
  });

  it("an Admin may remove themselves while another Admin remains", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"] });
    const lists = ok(await changeAccess("revoke", "admin", "AG11111", me("AG11111"), { cgs, cgsAuth: people() }));
    expect(lists.admins.map(p => p.domainId)).toEqual(["AG22222"]);
    expect([...accessCopy().admins]).toEqual(["AG22222"]);
  });

  it("an Admin may remove themselves while a fallback Admin remains", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    ok(await changeAccess("revoke", "admin", "AG11111", me("AG11111"), { cgs, cgsAuth: people() }));
    expect(cgs.stored.admin).toEqual([]);
  });

  it("removing a Senior Leader has no last-Admin check", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: [], seniors: ["AG33333"] });
    ok(await changeAccess("revoke", "senior", "AG33333", me(), { cgs, cgsAuth: people() }));
    expect(cgs.stored.senior).toEqual([]);
  });

  it("log failure leaves members unchanged and is 500", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"] });
    cgs.logFails = true;
    expect(await changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() })).toEqual({ status: 500, error: LOG_FAILED_TEXT });
    expect(await changeAccess("revoke", "admin", "AG22222", me(), { cgs, cgsAuth: people() })).toEqual({ status: 500, error: LOG_FAILED_TEXT });
    expect(await cgs.members()).toEqual({ admins: ["AG11111", "AG22222"], seniors: [], mgrs: [], tls: [], agents: [], devs: [] });
  });

  it("a membership write failing after its log row is 500, logged on the server without naming anyone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    cgs.writeFails = true;
    expect(await changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() })).toEqual({ status: 500, error: APPLY_UNCERTAIN_TEXT });
    expect(cgs.stored.senior).toEqual([]);
    expect(accessCopy().loadedAt).not.toBeNull(); // refreshed on that path
    expect(error).toHaveBeenCalledTimes(1);
    const line = error.mock.calls[0].map(String).join(" ");
    expect(line).toContain("not applied");
    expect(line).not.toMatch(/AG\d{5}|Cy|Three|Ada/);
  });

  it("CGSONE unset is 503 with the settings text", async () => {
    for (const op of ["grant", "revoke"] as const) {
      expect(await changeAccess(op, "admin", "AG22222", me(), { cgs: null, cgsAuth: people() })).toEqual({ status: 503, error: SETTINGS_TEXT });
    }
  });

  it("CGSONE or CGSAuth unreachable is 503", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"] });
    cgs.down = true;
    expect(await changeAccess("revoke", "admin", "AG22222", me(), { cgs, cgsAuth: people() })).toEqual({ status: 503, error: CHANGE_UNREACHABLE_TEXT });
    expect(await changeAccess("grant", "admin", "AG33333", me(), { cgs, cgsAuth: people() })).toEqual({ status: 503, error: CHANGE_UNREACHABLE_TEXT });
    cgs.down = false;
    const auth = people();
    auth.down = true;
    expect(await changeAccess("grant", "admin", "AG33333", me(), { cgs, cgsAuth: auth })).toEqual({ status: 503, error: CHANGE_UNREACHABLE_TEXT });
    expect(await changeAccess("grant", "admin", "AG33333", me(), { cgs, cgsAuth: null })).toEqual({ status: 503, error: CHANGE_UNREACHABLE_TEXT });
    expect(cgs.log).toHaveLength(0);
  });
});

describe("the access view", () => {
  it("lists CGSONE and fallback Admins with names, null when not an active associate", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111", FALLBACK, "AG55555"], seniors: ["AG33333"] });
    await refreshAccess(cgs);
    const view = await accessView({ cgs, cgsAuth: people() });
    expect(view.managedIn).toBe("cgsone");
    expect(view.admins).toEqual([
      { domainId: "AG11111", name: "Ada One", source: "cgsone" },
      { domainId: "AG55555", name: null, source: "cgsone" },
      { domainId: FALLBACK, name: "Fay Back", source: "settings" },
    ]);
    expect(view.seniors).toEqual([{ domainId: "AG33333", name: "Cy Three", source: "cgsone" }]);
  });

  it("without CGSONE shows the fallback Admins only, managed in settings", async () => {
    const view = await accessView({ cgs: null, cgsAuth: people() });
    expect(view).toEqual({ admins: [{ domainId: FALLBACK, name: "Fay Back", source: "settings" }], seniors: [], mgrs: [], tls: [], agents: [], history: [], managedIn: "settings" });
  });

  it("history is at most 100 rows with names, and each Domain ID is looked up once", async () => {
    const log = Array.from({ length: 150 }, (_, i) => ({
      action: "grant" as const, role: "rtmseniors", targetDomainId: i % 2 ? "AG33333" : "AG66666", approvedBy: "AG11111", approvedAt: new Date(2026, 0, 1, 0, i),
    }));
    const cgs = fakeCgsOne({ log });
    const auth = people();
    const lookups = vi.spyOn(auth, "associate");
    const view = await accessView({ cgs, cgsAuth: auth });
    expect(view.history).toHaveLength(100);
    expect(view.history[0]).toEqual({
      action: "grant", role: "senior", targetDomainId: "AG33333", targetName: "Cy Three",
      approvedBy: "AG11111", approvedByName: "Ada One", approvedAt: new Date(2026, 0, 1, 0, 149).toISOString(),
    });
    expect(view.history[1].targetName).toBeNull();
    expect(lookups.mock.calls.map(c => c[0]).sort()).toEqual([FALLBACK, "AG11111", "AG33333", "AG66666"]);
  });

  it("names are null when CGSAuth is unset or a lookup fails", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    await refreshAccess(cgs);
    expect((await accessView({ cgs, cgsAuth: null })).admins[0].name).toBeNull();
    const auth = people();
    auth.down = true;
    expect((await accessView({ cgs, cgsAuth: auth })).admins[0].name).toBeNull();
  });

  it("a failed history read keeps the lists from the copy and says the history is unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"], seniors: ["AG33333"] });
    await refreshAccess(cgs);
    cgs.down = true;
    const view = await accessView({ cgs, cgsAuth: people() });
    expect(view.admins.map(p => p.domainId)).toEqual(["AG11111", FALLBACK]);
    expect(view.seniors).toEqual([{ domainId: "AG33333", name: "Cy Three", source: "cgsone" }]);
    expect(view.history).toEqual([]);
    expect(view.historyUnavailable).toBe(true);
    cgs.down = false;
    expect((await accessView({ cgs, cgsAuth: people() })).historyUnavailable).toBeUndefined();
  });

  it("looks up at most 10 names at a time", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `AG${String(70000 + i)}`);
    const cgs = fakeCgsOne({ seniors: ids });
    await refreshAccess(cgs);
    const auth = people();
    let inFlight = 0;
    let most = 0;
    vi.spyOn(auth, "associate").mockImplementation(async () => {
      most = Math.max(most, ++inFlight);
      await new Promise(r => setTimeout(r, 2));
      inFlight--;
      return null;
    });
    const view = await accessView({ cgs, cgsAuth: auth });
    expect(view.seniors).toHaveLength(30);
    expect(most).toBe(10);
  });
});

describe("one change at a time", () => {
  it("two developers removing the last two Admins at the same moment leave one Admin", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"] });
    const deps = { cgs, cgsAuth: people() };
    const results = await Promise.all([
      changeAccess("revoke", "admin", "AG22222", me("AG11111"), deps),
      changeAccess("revoke", "admin", "AG11111", me("AG22222"), deps),
    ]);
    // The second is refused on a fresh read: it would remove the last Admin.
    expect(results.map(r => r.status)).toEqual([200, 409]);
    expect(results[1]).toEqual({ status: 409, error: LAST_ADMIN_TEXT });
    expect((await cgs.members()).admins).toEqual(["AG11111"]);
  });

  it("losing Admin does not stop a developer's queued change: the right comes from rtmdevs", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222", "AG33333"], devs: ["AG11111", "AG22222"] });
    await refreshAccess(cgs);
    const deps = { cgs, cgsAuth: people() };
    const results = await Promise.all([
      changeAccess("revoke", "admin", "AG11111", me("AG22222"), deps), // B removes A
      changeAccess("revoke", "admin", "AG22222", me("AG11111"), deps), // A removes B, queued behind
    ]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect((await cgs.members()).admins).toEqual(["AG33333"]);
  });

  it("a failed change does not stop the next one", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    cgs.logFails = true;
    const first = changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() });
    const auth = people();
    vi.spyOn(auth, "associate").mockRejectedValueOnce(new Error("boom"));
    const second = changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: auth });
    expect((await first).status).toBe(500);
    expect((await second).status).toBe(503);
    cgs.logFails = false;
    expect((await changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() })).status).toBe(200);
  });
});

describe("a stale read", () => {
  it("a slow read that began before a revoke does not put the removed Admin back", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"] });
    await refreshAccess(cgs);
    const realMembers = cgs.members.bind(cgs);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const stale = await realMembers(); // what the timer's read saw before the revoke
    vi.spyOn(cgs, "members").mockImplementationOnce(async () => { await gate; return stale; });
    const slow = refreshAccess(cgs);
    ok(await changeAccess("revoke", "admin", "AG22222", me("AG11111"), { cgs, cgsAuth: people() }));
    release();
    expect(await slow).toBe(false);
    expect([...accessCopy().admins]).toEqual(["AG11111"]);
  });

  it("stops asking CGSAuth for names after the first failure that is not 'not found'", async () => {
    setFallback();
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222", "AG33333"] });
    await refreshAccess(cgs);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const auth = people();
    const lookup = vi.spyOn(auth, "associate").mockRejectedValue(new Error("down"));
    const view = await accessView({ cgs, cgsAuth: auth });
    expect(lookup.mock.calls.length).toBeLessThanOrEqual(10);
    expect(view.admins.every(a => a.name === null)).toBe(true);
  });
});

describe("after a change", () => {
  it("re-reads once when the refresh fails, then shows the cached lists with the change laid over", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"], seniors: ["AG22222"] });
    await refreshAccess(cgs);
    const members = vi.spyOn(cgs, "members").mockRejectedValue(new Error("down"));
    const lists = ok(await changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() }));
    expect(members).toHaveBeenCalledTimes(2);
    expect(lists.seniors.map(p => p.domainId)).toEqual(["AG22222", "AG33333"]);
    expect(cgs.stored.senior).toEqual(["AG22222", "AG33333"]);
  });

  it("a removal is laid over too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"], seniors: ["AG22222"] });
    await refreshAccess(cgs);
    const real = cgs.members.bind(cgs);
    // The fresh read before the removal works; both re-reads after it fail.
    vi.spyOn(cgs, "members").mockImplementationOnce(real).mockRejectedValue(new Error("down"));
    const lists = ok(await changeAccess("revoke", "senior", "AG22222", me(), { cgs, cgsAuth: people() }));
    expect(lists.seniors).toEqual([]);
  });

  it("a failed history read after a change still answers 200, saying the history is unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    vi.spyOn(cgs, "history").mockRejectedValue(new Error("down"));
    const lists = ok(await changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() }));
    expect(lists.seniors.map(p => p.domainId)).toEqual(["AG33333"]);
    expect(lists.history).toEqual([]);
    expect(lists.historyUnavailable).toBe(true);
    expect(lists.managedIn).toBe("cgsone");
  });
});

describe("the access route", () => {
  it("refuses anyone not in rtmdevs, Admins included; any role in rtmdevs may", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111", "AG22222"], devs: ["AG33333"] });
    const deps = { cgs, cgsAuth: people() };
    for (const role of ["admin", "senior", "mgr", "tl", "agent"] as const) {
      for (const method of ["GET", "POST", "DELETE"] as const) {
        expect(await accessRequest(method, me("AG22222", role), { domainId: "AG33333", role: "admin" }, deps)).toEqual({ status: 403, body: { error: DEVS_ONLY_TEXT } });
      }
    }
    expect(cgs.log).toHaveLength(0);
    // A developer who is an agent on the floor (or viewing as anyone) may.
    const devAgent = me("AG33333", "agent", "u-agent");
    expect((await accessRequest("GET", devAgent, {}, deps)).status).toBe(200);
    expect((await accessRequest("POST", devAgent, { domainId: "AG11111", role: "senior" }, deps)).status).toBe(200);
    expect((await accessRequest("DELETE", devAgent, { domainId: "AG11111", role: "senior" }, deps)).status).toBe(200);
    expect(cgs.log.map(r => r.action)).toEqual(["grant", "revoke"]);
  });

  it("reads the groups on a first request before deciding, and refuses nobody known as a developer", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"], devs: ["AG11111"] });
    expect(accessCopy().loadedAt).toBeNull();
    expect((await accessRequest("POST", me(), { domainId: "AG33333", role: "senior" }, { cgs, cgsAuth: people() })).status).toBe(200);
    // Managed in settings (no CGSONE): rtmdevs cannot be read, so nobody opens the screen.
    reset();
    expect(await accessRequest("GET", me(FALLBACK), {}, { cgs: null, cgsAuth: people() })).toEqual({ status: 403, body: { error: DEVS_ONLY_TEXT } });
  });

  it("POST and DELETE read { domainId, role }; a bad role is 400", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"], devs: ["AG11111", FALLBACK] });
    const deps = { cgs, cgsAuth: people() };
    expect((await accessRequest("POST", me(), { domainId: "AG33333", role: "boss" }, deps)).status).toBe(400);
    expect((await accessRequest("POST", me(), { domainId: "AG33333" }, deps)).status).toBe(400);
    expect((await accessRequest("POST", me(), { domainId: "AG33333", role: "toString" }, deps)).status).toBe(400);
    const r = await accessRequest("POST", me(), { domainId: "AG33333", role: "admin" }, deps);
    expect(r.status).toBe(200);
    expect((r.body as AccessView).admins.map(p => p.domainId)).toContain("AG33333");
  });

  it("manages the Manager, Team Lead and Agent groups too, and shows them", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"], devs: ["AG11111"] });
    const deps = { cgs, cgsAuth: people() };
    for (const role of ["mgr", "tl", "agent"] as const) {
      const r = await accessRequest("POST", me(), { domainId: "AG33333", role }, deps);
      expect(r.status).toBe(200);
    }
    expect(cgs.stored).toMatchObject({ mgr: ["AG33333"], tl: ["AG33333"], agent: ["AG33333"] });
    expect(cgs.log.map(r => r.role)).toEqual(["rtmmanagers", "rtmteamleads", "rtmagents"]);
    const view = (await accessRequest("GET", me(), {}, deps)).body as AccessView;
    expect([view.mgrs, view.tls, view.agents].map(l => l.map(p => p.domainId))).toEqual([["AG33333"], ["AG33333"], ["AG33333"]]);
    expect(view.history[0]).toMatchObject({ action: "grant", role: "agent", targetDomainId: "AG33333" });
    expect(await accessRequest("POST", me(), { domainId: "AG33333", role: "agent" }, deps)).toEqual({ status: 409, body: { error: "This person is already an Agent." } });
    expect((await accessRequest("DELETE", me(), { domainId: "AG33333", role: "tl" }, deps)).status).toBe(200);
    expect(cgs.stored.tl).toEqual([]);
  });

  it("GET during an outage answers the last good copy, without history", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"], seniors: ["AG33333"], devs: ["AG11111"] });
    await refreshAccess(cgs);
    cgs.down = true;
    const r = await accessRequest("GET", me(), {}, { cgs, cgsAuth: people() });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      admins: [{ domainId: "AG11111", name: "Ada One", source: "cgsone" }, { domainId: FALLBACK, name: "Fay Back", source: "settings" }],
      seniors: [{ domainId: "AG33333", name: "Cy Three", source: "cgsone" }],
      mgrs: [], tls: [], agents: [],
      history: [],
      managedIn: "cgsone",
      historyUnavailable: true,
      canChange: true,
    });
  });

  it("GET answers 503 only when CGSONE is unreachable and nothing was ever read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"], devs: ["AG11111", FALLBACK] });
    cgs.down = true;
    expect(await accessRequest("GET", me(), {}, { cgs, cgsAuth: people() })).toEqual({ status: 503, body: { error: VIEW_UNREACHABLE_TEXT } });
    // Strict before the first read: the lists failing is enough, even when the history could be read.
    cgs.down = false;
    const members = vi.spyOn(cgs, "members").mockRejectedValueOnce(new Error("down"));
    const history = vi.spyOn(cgs, "history");
    expect(await accessRequest("GET", me(), {}, { cgs, cgsAuth: people() })).toEqual({ status: 503, body: { error: VIEW_UNREACHABLE_TEXT } });
    expect(history).not.toHaveBeenCalled();
    members.mockRestore();
    // It reads now when it can, rather than show empty lists.
    cgs.down = false;
    const r = await accessRequest("GET", me(), {}, { cgs, cgsAuth: people() });
    expect((r.body as AccessView).admins.map(p => p.domainId)).toEqual(["AG11111", FALLBACK]);
  });
});

describe("locked access (RTM_ACCESS_LOCKED)", () => {
  const MANAGER = "AG22222";

  it("unlocked: every developer may add and remove, and is told so", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"], devs: ["AG11111", FALLBACK] });
    const deps = { cgs, cgsAuth: people() };
    expect((await accessRequest("GET", me(), {}, deps)).body).toMatchObject({ canChange: true });
    const r = await accessRequest("POST", me(), { domainId: "AG33333", role: "senior" }, deps);
    expect(r).toMatchObject({ status: 200, body: { canChange: true } });
  });

  it("locked: a developer not named a manager sees the lists but may not add or remove", async () => {
    setLock(true, MANAGER);
    const cgs = fakeCgsOne({ admins: ["AG11111", MANAGER], seniors: ["AG33333"], devs: ["AG11111", MANAGER] });
    const deps = { cgs, cgsAuth: people() };
    const view = await accessRequest("GET", me(), {}, deps);
    expect(view).toMatchObject({ status: 200, body: { canChange: false } });
    expect(await accessRequest("POST", me(), { domainId: "AG33333", role: "admin" }, deps)).toEqual({ status: 403, body: { error: ACCESS_LOCKED_TEXT } });
    expect(await accessRequest("DELETE", me(), { domainId: "AG33333", role: "senior" }, deps)).toEqual({ status: 403, body: { error: ACCESS_LOCKED_TEXT } });
    expect(await changeAccess("revoke", "senior", "AG33333", me(), deps)).toEqual({ status: 403, error: ACCESS_LOCKED_TEXT });
    expect(cgs.log).toHaveLength(0);
    expect(cgs.stored.senior).toEqual(["AG33333"]);
  });

  it("locked: a named manager who is a developer may add and remove", async () => {
    setLock(true, MANAGER);
    const cgs = fakeCgsOne({ admins: ["AG11111", MANAGER], devs: ["AG11111", MANAGER] });
    const deps = { cgs, cgsAuth: people() };
    expect((await accessRequest("GET", me(MANAGER), {}, deps)).body).toMatchObject({ canChange: true });
    expect(await accessRequest("POST", me(MANAGER), { domainId: "AG33333", role: "senior" }, deps)).toMatchObject({ status: 200, body: { canChange: true } });
    expect((await accessRequest("DELETE", me(MANAGER), { domainId: "AG33333", role: "senior" }, deps)).status).toBe(200);
    expect(cgs.log.map(r => r.action)).toEqual(["grant", "revoke"]);
  });

  it("locked: a named manager who is not a developer still may not open the screen", async () => {
    setLock(true, MANAGER);
    const deps = { cgs: fakeCgsOne({ admins: ["AG11111", MANAGER], devs: ["AG11111"] }), cgsAuth: people() };
    expect(await accessRequest("GET", me(MANAGER), {}, deps)).toEqual({ status: 403, body: { error: DEVS_ONLY_TEXT } });
  });

  it("locked with no managers named: nobody may add or remove", async () => {
    setLock(true);
    const deps = { cgs: fakeCgsOne({ admins: ["AG11111"], devs: ["AG11111", FALLBACK] }), cgsAuth: people() };
    expect((await accessRequest("GET", me(FALLBACK), {}, deps)).body).toMatchObject({ canChange: false });
    expect((await accessRequest("POST", me(FALLBACK), { domainId: "AG33333", role: "senior" }, deps)).status).toBe(403);
  });
});
