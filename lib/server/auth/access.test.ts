import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessCopy, refreshAccess, startAccessRefresh } from "./access";
import * as cgsoneModule from "./cgsone";
import { fakeCgsOne } from "./cgsone.fake";
import { accessLists } from "./lists";

vi.mock("./cgsone", async importOriginal => ({ ...(await importOriginal<typeof import("./cgsone")>()), cgsOne: vi.fn(() => null) }));

const g = globalThis as unknown as { __accessCopy?: { timer?: ReturnType<typeof setInterval> } };
const reset = () => { clearInterval(g.__accessCopy?.timer); delete g.__accessCopy; };

beforeEach(() => { reset(); vi.stubEnv("RTM_ADMIN_IDS", "AG00001"); });
afterEach(() => { reset(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("access copy", () => {
  it("a failed refresh keeps the last good copy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const one = fakeCgsOne({ admins: ["AG11111"], seniors: ["ag22222"] });
    expect(await refreshAccess(one)).toBe(true);
    expect([...accessCopy().admins]).toEqual(["AG11111"]);
    expect([...accessCopy().seniors]).toEqual(["AG22222"]);
    one.down = true;
    expect(await refreshAccess(one)).toBe(false);
    expect([...accessCopy().admins]).toEqual(["AG11111"]);
    expect(accessCopy().loadedAt).not.toBeNull();
  });

  it("keeps the developers group, which never makes anyone an Admin", async () => {
    expect([...accessLists().devs]).toEqual([]);
    await refreshAccess(fakeCgsOne({ devs: ["ag33333"] }));
    expect([...accessCopy().devs]).toEqual(["AG33333"]);
    const lists = accessLists();
    expect([...lists.devs]).toEqual(["AG33333"]);
    expect(lists.admins.has("AG33333")).toBe(false);
  });

  it("fallback Admins are always present, before any load too", async () => {
    expect(accessCopy().loadedAt).toBeNull();
    expect([...accessLists().admins]).toEqual(["AG00001"]);
    await refreshAccess(fakeCgsOne({ admins: ["AG11111"], seniors: ["AG22222"] }));
    const lists = accessLists();
    expect([...lists.admins].sort()).toEqual(["AG00001", "AG11111"]);
    expect([...lists.seniors]).toEqual(["AG22222"]);
  });

  it("warns once when both groups read empty, again only after a change", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const one = fakeCgsOne();
    await refreshAccess(one);
    await refreshAccess(one);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("rtmadmins");
    await one.grant("admin", "AG11111", "AG00001");
    await refreshAccess(one);
    await one.revoke("admin", "AG11111", "AG00001");
    await refreshAccess(one);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("does nothing without CGSONE", async () => {
    expect(await refreshAccess(null)).toBe(false);
    expect(accessCopy().loadedAt).toBeNull();
  });

  it("startAccessRefresh waits at most 5 s and starts the interval once", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const one = fakeCgsOne({ admins: ["AG11111"] });
    const members = vi.spyOn(one, "members").mockImplementation(() => new Promise(() => {}));
    vi.mocked(cgsoneModule.cgsOne).mockReturnValue(one);
    let done = false;
    const p = startAccessRefresh().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
    expect(members).toHaveBeenCalledTimes(1);
    await startAccessRefresh();
    expect(members).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(members).toHaveBeenCalledTimes(2);
  });
});
