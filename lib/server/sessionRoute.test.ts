import { expect, it, vi } from "vitest";

// POST /api/session ("View as") with the guard faked: the session's open streams must hear of the new view.
const m = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/server/guard", async () => ({
  ...(await vi.importActual<object>("@/lib/server/guard")),
  authorize: async () => ({ sid: "s1", me: { domainId: "AG10001" }, S: { agents: [], people: {}, org: [] }, rt: {} }),
}));
vi.mock("@/lib/server/session", () => ({ canViewAs: () => true, isRole: () => true, writeView: async () => { m.calls.push("saved"); } }));
vi.mock("@/lib/server/demo", () => ({ demoViewWho: () => null }));

import { onSessionFloorChange } from "./floor";
import { POST } from "@/app/api/session/route";

it("View as ends the session's streams once the view is saved, and nobody else's", async () => {
  const stops = [onSessionFloorChange("s1", () => m.calls.push("s1 told")), onSessionFloorChange("s2", () => m.calls.push("s2 told"))];
  const res = await POST(new Request("http://test/api/session", { method: "POST", body: JSON.stringify({ role: "admin" }) }));
  expect(res.status).toBe(200);
  expect(m.calls).toEqual(["saved", "s1 told"]);
  stops.forEach(stop => stop());
});
