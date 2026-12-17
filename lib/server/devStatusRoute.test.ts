import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/dev/status with the sign-in, the dev list and the status faked: only developers may read it, floor or not.
const m = vi.hoisted(() => ({ devs: new Set<string>(), signedIn: true, reads: 0 }));
vi.mock("@/lib/server/guard", async () => ({
  ...(await vi.importActual<object>("@/lib/server/guard")),
  signedIn: async () => (m.signedIn ? { me: { domainId: "AG10001", role: "admin" } } : Response.json({ error: "Sign in." }, { status: 401 })),
}));
vi.mock("@/lib/server/session", () => ({ canViewAs: (me: { domainId: string }) => m.devs.has(me.domainId) }));
vi.mock("@/lib/server/devStatus", () => ({ devStatus: async () => (m.reads++, { at: "2026-12-17T14:00:00.000Z", orgs: [] }) }));

import { GET } from "@/app/api/dev/status/route";

beforeEach(() => { m.devs = new Set(); m.signedIn = true; m.reads = 0; });

describe("GET /api/dev/status", () => {
  it("sends someone who is not signed in to sign in", async () => {
    m.signedIn = false;
    expect((await GET()).status).toBe(401);
    expect(m.reads).toBe(0);
  });
  it("refuses an Admin who is not a developer, reading nothing", async () => {
    const res = await GET();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "The Developer area is for developers." });
    expect(m.reads).toBe(0);
  });
  it("gives a developer the status, never cached", async () => {
    m.devs.add("AG10001");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ at: "2026-12-17T14:00:00.000Z", orgs: [] });
  });
});
