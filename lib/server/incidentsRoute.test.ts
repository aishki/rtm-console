import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Incident, View } from "@/lib/types";

// GET /api/incidents with the guard faked: one page of the caller's span, and only for roles with the Dashboards tab.
const m = vi.hoisted(() => ({ view: { role: "admin", who: null } as View, tabs: ["dash"] as string[], S: { people: {}, incidents: [] as Incident[] } }));
vi.mock("@/lib/server/guard", async () => ({
  ...(await vi.importActual<object>("@/lib/server/guard")),
  authorize: async () => ({ view: m.view, perms: { tabs: m.tabs }, S: m.S }),
}));

import { GET } from "@/app/api/incidents/route";

const get = async (query = "") => GET(new Request(`http://test/api/incidents${query}`));

beforeEach(() => {
  m.view = { role: "admin", who: null };
  m.tabs = ["dash"];
  m.S.people = { ann: { name: "Lee, Ann", supervisor: "tl1" }, bo: { name: "Tan, Bo", supervisor: "tl2" } };
  m.S.incidents = Array.from({ length: 60 }, (_, i) => ({ inc: `INC-${60 - i}`, agentId: i % 2 ? "ann" : "bo", agent: i % 2 ? "Lee, Ann" : "Tan, Bo", team: i % 2 ? "Alpha" : "Beta", status: "Open" }) as Incident);
});

describe("GET /api/incidents", () => {
  it("sends one page, newest first, with the totals", async () => {
    const r = await (await get("?page=2&size=25")).json();
    expect(r.rows).toHaveLength(25);
    expect(r.rows[0].inc).toBe("INC-35");
    expect([r.matching, r.total, r.slice.pages]).toEqual([60, 60, 3]);
  });

  it("keeps a Team Lead to their own agents, and applies the search and queue filter", async () => {
    m.view = { role: "tl", who: "tl1" };
    const mine = await (await get()).json();
    expect([mine.total, new Set(mine.rows.map((i: Incident) => i.agentId))]).toEqual([30, new Set(["ann"])]);
    expect((await (await get("?queue=Beta")).json()).matching).toBe(0);
    m.view = { role: "admin", who: null };
    expect((await (await get("?q=tan&queue=Beta")).json()).matching).toBe(30);
  });

  it("refuses a role without the Dashboards tab", async () => {
    m.tabs = ["myview"];
    expect((await get()).status).toBe(403);
  });
});
