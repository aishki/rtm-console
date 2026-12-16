import { beforeEach, describe, expect, it, vi } from "vitest";

// POST /api/instances/ack-all with the guard and the dev list faked: only developers may run it, whatever their role.
const m = vi.hoisted(() => ({ devs: new Set<string>(), acked: 0, published: 0 }));
vi.mock("@/lib/server/guard", async () => ({
  ...(await vi.importActual<object>("@/lib/server/guard")),
  authorize: async () => ({
    me: { domainId: "AG10001", role: "admin" }, view: { role: "admin", who: null }, perms: {},
    rt: { engine: { ackAll: () => (m.acked += 3, 3) }, publish: () => m.published++ },
  }),
  actorOf: () => ({ role: "admin", who: null }),
}));
vi.mock("@/lib/server/session", () => ({ canViewAs: (me: { domainId: string }) => m.devs.has(me.domainId) }));

import { POST } from "@/app/api/instances/ack-all/route";

beforeEach(() => { m.devs = new Set(); m.acked = 0; m.published = 0; });

describe("POST /api/instances/ack-all", () => {
  it("refuses an Admin who is not a developer, acknowledging nothing", async () => {
    const res = await POST();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Acknowledge all is for developers." });
    expect(m.acked).toBe(0);
  });
  it("acknowledges and publishes for a developer", async () => {
    m.devs.add("AG10001");
    const res = await POST();
    expect(await res.json()).toEqual({ count: 3 });
    expect(m.published).toBe(1);
  });
});
