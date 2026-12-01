import { beforeEach, describe, expect, it, vi } from "vitest";

// POST /api/floor with the session, the runtime and the store faked: what matters is the order of what it does, and that
// only the caller's own session is told.
const m = vi.hoisted(() => ({
  calls: [] as string[],
  session: null as unknown,
  connected: ["commercial"] as string[],
  running: {} as Record<string, unknown>,
  saveFails: false,
}));
vi.mock("@/lib/server/guard", async () => ({
  ...(await vi.importActual<object>("@/lib/server/guard")),
  signedIn: async () => m.session,
}));
vi.mock("@/lib/server/runtime", () => ({
  connectedOrgs: () => m.connected,
  orgRuntime: (org: string) => m.running[org],
  privateFloor: (sid: string, kind: string, seedOrg?: string) => {
    m.calls.push(`private ${sid} ${kind} ${seedOrg}`);
    return { feed: { kind }, engine: { S: { agents: [] } } };
  },
}));
vi.mock("@/lib/server/store", () => ({
  store: () => ({
    setSessionFloor: async (sid: string, floor: string) => {
      if (m.saveFails) throw new Error("down");
      m.calls.push(`save ${sid} ${floor}`);
    },
    floorChosen: (by: { role: string; domainId?: string }, floor: string) => m.calls.push(`audit ${by.role} ${by.domainId} ${floor}`),
  }),
}));

import { POST } from "@/app/api/floor/route";
import { onSessionFloorChange } from "./floor";

const choose = (floor: unknown) => POST(new Request("http://x/api/floor", { method: "POST", body: JSON.stringify({ floor }) }));
const admin = {
  sid: "sid-a", floor: "commercial", view: { role: "agent", who: "u-1" },
  me: { domainId: "AG10001", name: "Ada", role: "admin", who: null, org: "commercial" },
  orgs: (["commercial", "gbd", "specialty"] as const).map(org => ({ org, role: "admin", who: null })),
};
const lead = {
  sid: "sid-b", floor: "gbd", view: { role: "tl", who: "u-tl" },
  me: { domainId: "AG10002", name: "Tia", role: "tl", who: "u-tl", org: "gbd" },
  orgs: [{ org: "gbd", role: "tl", who: "u-tl" }],
};

beforeEach(() => {
  m.calls = [];
  m.session = admin;
  m.connected = ["commercial"];
  m.running = { commercial: { feed: { kind: "gencloud" }, genesysOrg: "commercial", engine: { S: { agents: [] } } } };
  m.saveFails = false;
});

describe("POST /api/floor", () => {
  it("starts the private floor before saving the choice, audits it as the real person, and tells only this session", async () => {
    const mine = vi.fn(), theirs = vi.fn();
    const offA = onSessionFloorChange("sid-a", mine), offB = onSessionFloorChange("sid-b", theirs);
    const res = await choose("sim");
    expect(res.status).toBe(200);
    expect(m.calls).toEqual(["private sid-a sim commercial", "save sid-a sim", "audit agent AG10001 sim"]);
    expect(await res.json()).toEqual({ floor: "sim", feed: "sim", genesysOrg: null, realNames: false, cueAgent: null, notice: null });
    expect(mine).toHaveBeenCalledTimes(1);
    expect(theirs).not.toHaveBeenCalled();
    offA(); offB();
  });

  it("answers an org's summary, or why it shows nothing yet", async () => {
    expect(await (await choose("commercial")).json()).toMatchObject({ floor: "commercial", feed: "gencloud", genesysOrg: "commercial", notice: null });
    expect(await (await choose("gbd")).json()).toMatchObject({ floor: "gbd", feed: null, genesysOrg: "gbd", notice: "This org is not connected yet." });
    m.connected = ["commercial", "gbd"];
    expect(await (await choose("gbd")).json()).toMatchObject({ floor: "gbd", feed: null, notice: "The console is starting. Try again in a minute." });
  });

  it("refuses another person's org and private floors to anyone but an Admin, saving nothing", async () => {
    m.session = lead;
    const other = await choose("specialty");
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "Not one of your floors." });
    const sim = await choose("demo");
    expect(sim.status).toBe(403);
    expect(await sim.json()).toEqual({ error: "Your role does not allow this action." });
    expect((await choose("nowhere")).status).toBe(400);
    expect(m.calls).toEqual([]);
  });

  it("passes on the answer for someone not signed in or not let in", async () => {
    m.session = Response.json({ error: "Not signed in." }, { status: 401 });
    expect((await choose("commercial")).status).toBe(401);
  });

  it("says so when the choice cannot be saved, and tells nobody", async () => {
    m.saveFails = true;
    const mine = vi.fn();
    const off = onSessionFloorChange("sid-a", mine);
    const res = await choose("gbd");
    expect(res.status).toBe(503);
    expect(mine).not.toHaveBeenCalled();
    expect(m.calls.some(c => c.startsWith("audit"))).toBe(false);
    off();
  });
});
