import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashSession, newSessionValue } from "./auth/sessions";

// POST /api/login and /api/logout with the cookies, the sign-in check and the store faked: a stream keeps the cookies
// it opened with, so the session this browser had before must end here, with its streams.
const m = vi.hoisted(() => ({ calls: [] as string[], cookie: undefined as string | undefined, ok: true, deleteFails: false }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (m.cookie ? { value: m.cookie } : undefined), set: () => {}, delete: () => {} }) }));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "test" }) }));
vi.mock("@/lib/server/auth/login", () => ({ signIn: async () => (m.ok ? { status: 200, cookie: "new", next: "/" } : { status: 401, error: "Wrong password." }) }));
vi.mock("@/lib/server/auth/cgsauth", () => ({ cgsAuth: () => null }));
vi.mock("@/lib/server/session", () => ({ VIEW_COOKIE: "rtm_view", accessLists: () => ({}) }));
vi.mock("@/lib/server/guard", () => ({ deny: (status: number, error: string) => Response.json({ error }, { status }), readJson: async () => ({}) }));
vi.mock("@/lib/server/runtime", () => ({ orgFloors: () => [], dropPrivateFloors: (sid: string) => m.calls.push(`floors ${sid}`) }));
vi.mock("@/lib/server/push", () => ({ forgetSubscriptions: (e: string[]) => m.calls.push(`forget ${e.join()}`) }));
vi.mock("@/lib/server/store", () => ({ store: () => ({ deleteSession: async (sid: string) => {
  if (m.deleteFails) throw new Error("down");
  m.calls.push(`delete ${sid}`);
  return ["endpoint"];
} }) }));

import { POST as login } from "@/app/api/login/route";
import { POST as logout } from "@/app/api/logout/route";
import { onSessionFloorChange } from "./floor";

const req = () => new Request("http://test/", { method: "POST" });
let sid = "";
beforeEach(() => {
  Object.assign(m, { calls: [], cookie: newSessionValue(), ok: true, deleteFails: false });
  sid = hashSession(m.cookie!);
  onSessionFloorChange(sid, () => m.calls.push("streams told"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe.each([["signing in over an open session", login], ["signing out", logout]])("%s", (_, post) => {
  it("ends the old session, its private floors and its streams", async () => {
    expect((await post(req())).status).toBe(200);
    expect(m.calls).toEqual([`floors ${sid}`, `delete ${sid}`, "forget endpoint", "streams told"]);
  });
  it("still ends its streams when the session cannot be deleted", async () => {
    m.deleteFails = true;
    expect((await post(req())).status).toBe(200);
    expect(m.calls).toContain("streams told");
  });
});

it("a failed sign-in leaves the open session alone", async () => {
  m.ok = false;
  expect((await login(req())).status).toBe(401);
  expect(m.calls).toEqual([]);
});
