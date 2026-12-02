import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LAST_ADMIN_TEXT, LOG_FAILED_TEXT, NOT_ASSOCIATE_TEXT, ROLE_DENIED_TEXT, SETTINGS_TEXT,
  type AccessView, accessCopy, accessRequest, accessView, changeAccess, refreshAccess,
} from "./access";
import type { AccessRole } from "./cgsone";
import { fakeCgsOne } from "./cgsone.fake";
import { fakeCgsAuth } from "./cgsauth.fake";
import { fallbackAdmins } from "./lists";
import { UNAVAILABLE_TEXT } from "./login";
import type { Me } from "./sessions";
import type { Role } from "@/lib/types";

vi.mock("./lists", async importOriginal => ({ ...(await importOriginal<typeof import("./lists")>()), fallbackAdmins: vi.fn() }));

const g = globalThis as unknown as { __accessCopy?: { timer?: ReturnType<typeof setInterval> } };
const reset = () => { clearInterval(g.__accessCopy?.timer); delete g.__accessCopy; };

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

beforeEach(() => { reset(); setFallback(FALLBACK); });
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
    expect(await cgs.members()).toEqual({ admins: ["AG11111", "AG22222"], seniors: [] });
  });

  it("a membership write failing after its log row is 500, logged on the server without naming anyone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    cgs.writeFails = true;
    expect(await changeAccess("grant", "senior", "AG33333", me(), { cgs, cgsAuth: people() })).toEqual({ status: 500, error: LOG_FAILED_TEXT });
    expect(cgs.stored.senior).toEqual([]);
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
    expect(await changeAccess("revoke", "admin", "AG22222", me(), { cgs, cgsAuth: people() })).toEqual({ status: 503, error: UNAVAILABLE_TEXT });
    expect(await changeAccess("grant", "admin", "AG33333", me(), { cgs, cgsAuth: people() })).toEqual({ status: 503, error: UNAVAILABLE_TEXT });
    cgs.down = false;
    const auth = people();
    auth.down = true;
    expect(await changeAccess("grant", "admin", "AG33333", me(), { cgs, cgsAuth: auth })).toEqual({ status: 503, error: UNAVAILABLE_TEXT });
    expect(await changeAccess("grant", "admin", "AG33333", me(), { cgs, cgsAuth: null })).toEqual({ status: 503, error: UNAVAILABLE_TEXT });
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
    expect(view).toEqual({ admins: [{ domainId: FALLBACK, name: "Fay Back", source: "settings" }], seniors: [], history: [], managedIn: "settings" });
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

  it("a failed history read throws, for the route to answer 503", async () => {
    const cgs = fakeCgsOne();
    cgs.down = true;
    await expect(accessView({ cgs, cgsAuth: people() })).rejects.toThrow();
  });
});

describe("the access route", () => {
  it("refuses non-Admins; uses the real role", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    const deps = { cgs, cgsAuth: people() };
    for (const role of ["senior", "mgr", "tl", "agent"] as const) {
      for (const method of ["GET", "POST", "DELETE"] as const) {
        expect(await accessRequest(method, me("AG22222", role), { domainId: "AG33333", role: "admin" }, deps)).toEqual({ status: 403, body: { error: ROLE_DENIED_TEXT } });
      }
    }
    expect(cgs.log).toHaveLength(0);
    // An Admin viewing the floor as a Team Lead keeps their real role.
    const asTl = me("AG11111", "admin", "Some Team Lead");
    expect((await accessRequest("GET", asTl, {}, deps)).status).toBe(200);
    expect((await accessRequest("POST", asTl, { domainId: "AG33333", role: "senior" }, deps)).status).toBe(200);
    expect((await accessRequest("DELETE", asTl, { domainId: "AG33333", role: "senior" }, deps)).status).toBe(200);
    expect(cgs.log.map(r => r.action)).toEqual(["grant", "revoke"]);
  });

  it("POST and DELETE read { domainId, role }; a bad role is 400", async () => {
    const cgs = fakeCgsOne({ admins: ["AG11111"] });
    const deps = { cgs, cgsAuth: people() };
    expect((await accessRequest("POST", me(), { domainId: "AG33333", role: "boss" }, deps)).status).toBe(400);
    expect((await accessRequest("POST", me(), { domainId: "AG33333" }, deps)).status).toBe(400);
    expect((await accessRequest("POST", me(), { domainId: "AG33333", role: "toString" }, deps)).status).toBe(400);
    const r = await accessRequest("POST", me(), { domainId: "AG33333", role: "admin" }, deps);
    expect(r.status).toBe(200);
    expect((r.body as AccessView).admins.map(p => p.domainId)).toContain("AG33333");
  });

  it("GET answers 503 when CGSONE is unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne();
    cgs.down = true;
    expect(await accessRequest("GET", me(), {}, { cgs, cgsAuth: people() })).toEqual({ status: 503, body: { error: UNAVAILABLE_TEXT } });
  });
});
