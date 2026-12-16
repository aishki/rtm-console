import { beforeEach, describe, expect, it, vi } from "vitest";

// authorize() when the floor the session views has no runtime: an org without a token says so; one with a token is starting.
const m = vi.hoisted(() => ({ session: null as unknown, kept: undefined as unknown, connected: [] as string[] }));
vi.mock("@/lib/server/session", () => ({ readSession: async (kept?: unknown) => { m.kept = kept; return m.session; } }));
vi.mock("@/lib/server/runtime", () => ({
  connectedOrgs: () => m.connected,
  runtimeForFloor: () => null,
}));

import { authorize } from "./guard";

const session = (floor: string) => ({ sid: "s", floor, view: { role: "admin", who: null }, me: {}, orgs: [] });

beforeEach(() => { m.connected = []; });

describe("authorize without a runtime for the floor", () => {
  it("says the org is not connected when it has no token", async () => {
    m.session = session("gbd");
    const res = (await authorize()) as Response;
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "This org is not connected yet." });
  });

  it("says the console is starting when the org has a token", async () => {
    m.session = session("gbd");
    m.connected = ["gbd"];
    const res = (await authorize()) as Response;
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "The console is starting. Try again in a minute." });
  });
});

it("authorize reads the session from the cookies it is given (a stream's re-check)", async () => {
  m.session = null;
  const jar = { get: () => undefined, delete: () => undefined };
  expect(((await authorize(jar)) as Response).status).toBe(401);
  expect(m.kept).toBe(jar);
});
