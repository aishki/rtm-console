import { beforeEach, describe, expect, it, vi } from "vitest";

// POST /api/floor with the session, the runtime and the store faked: what matters is the order of what it does, and that
// only the caller's own session is told.
const m = vi.hoisted(() => ({
  calls: [] as string[],
  session: null as unknown,
  connected: ["commercial"] as string[],
  running: {} as Record<string, unknown>,
  saveFails: false,
  lenient: null as unknown,
  privates: new Set<string>(),
  // rtmdevs: the Admin fixture is a developer, the Team Lead is not.
  devs: new Set<string>(["AG10001"]),
}));
vi.mock("@/lib/server/guard", async () => ({
  ...(await vi.importActual<object>("@/lib/server/guard")),
  signedIn: async () => m.session,
}));
vi.mock("@/lib/server/session", () => ({
  readSession: async () => m.lenient,
  canViewAs: (me: { domainId: string }) => m.devs.has(me.domainId),
}));
vi.mock("@/lib/server/runtime", () => ({
  connectedOrgs: () => m.connected,
  orgRuntime: (org: string) => m.running[org],
  hasPrivateFloor: (sid: string, kind: string) => m.privates.has(`${sid} ${kind}`),
  dropPrivateFloor: (sid: string, kind: string) => m.calls.push(`drop ${sid} ${kind}`),
  dropPrivateFloors: (sid: string) => m.calls.push(`drop ${sid} all`),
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

import { GET, POST } from "@/app/api/floor/route";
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
  m.devs = new Set(["AG10001"]);
  m.lenient = null;
  m.privates = new Set();
});

describe("POST /api/floor", () => {
  it("starts the private floor before saving the choice, audits it as the real person, and tells only this session", async () => {
    const mine = vi.fn(), theirs = vi.fn();
    const offA = onSessionFloorChange("sid-a", mine), offB = onSessionFloorChange("sid-b", theirs);
    const res = await choose("sim");
    expect(res.status).toBe(200);
    expect(m.calls).toEqual(["private sid-a sim commercial", "save sid-a sim", "drop sid-a demo", "audit agent AG10001 sim"]);
    expect(await res.json()).toEqual({ floor: "sim", feed: "sim", genesysOrg: null, realNames: false, cueAgent: null, notice: null });
    expect(mine).toHaveBeenCalledTimes(1);
    expect(theirs).not.toHaveBeenCalled();
    offA(); offB();
  });

  it("drops this session's own simulator and demo floor once it chooses an org", async () => {
    expect((await choose("gbd")).status).toBe(200);
    expect(m.calls).toEqual(["save sid-a gbd", "drop sid-a all", "audit agent AG10001 gbd"]);
  });

  it("drops the other private kind when it chooses one, so only one runs at a time", async () => {
    await choose("demo");
    expect(m.calls).toEqual(["private sid-a demo commercial", "save sid-a demo", "drop sid-a sim", "audit agent AG10001 demo"]);
  });

  it("answers an org's summary, or why it shows nothing yet", async () => {
    expect(await (await choose("commercial")).json()).toMatchObject({ floor: "commercial", feed: "gencloud", genesysOrg: "commercial", notice: null });
    expect(await (await choose("gbd")).json()).toMatchObject({ floor: "gbd", feed: null, genesysOrg: "gbd", notice: "This org is not connected yet." });
    m.connected = ["commercial", "gbd"];
    expect(await (await choose("gbd")).json()).toMatchObject({ floor: "gbd", feed: null, notice: "The console is starting. Try again in a minute." });
  });

  it("refuses another person's org and private floors to anyone but a developer, saving nothing", async () => {
    m.session = lead;
    const other = await choose("specialty");
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "Not one of your floors." });
    const sim = await choose("demo");
    expect(sim.status).toBe(403);
    expect(await sim.json()).toEqual({ error: "The simulation and demo floors are for developers." });
    expect((await choose("nowhere")).status).toBe(400);
    // An Admin who is not in rtmdevs gets the orgs only.
    m.session = admin;
    m.devs = new Set();
    expect((await choose("sim")).status).toBe(403);
    expect(m.calls).toEqual([]);
  });

  it("lets a developer open the simulator whatever their role", async () => {
    m.session = lead;
    m.devs = new Set(["AG10002"]);
    expect((await choose("sim")).status).toBe(200);
    expect(m.calls[0]).toBe("private sid-b sim gbd");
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
    expect(m.calls.some(c => c.startsWith("drop"))).toBe(false);
    off();
  });

  it("stops a private floor it has just started when the choice cannot be saved, but not one that was already running", async () => {
    m.saveFails = true;
    expect((await choose("sim")).status).toBe(503);
    expect(m.calls).toEqual(["private sid-a sim commercial", "drop sid-a sim"]);
    m.calls = [];
    m.privates.add("sid-a demo");
    expect((await choose("demo")).status).toBe(503);
    expect(m.calls).toEqual(["private sid-a demo commercial"]);
  });
});

describe("GET /api/floor", () => {
  const get = () => GET();

  it("gives the switcher the floor viewed, the person's orgs (connected: has a token) and whether private floors are open to them", async () => {
    m.lenient = admin;
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      floor: "commercial",
      orgs: [{ org: "commercial", role: "admin", connected: true }, { org: "gbd", role: "admin", connected: false }, { org: "specialty", role: "admin", connected: false }],
      canPrivateFloors: true,
      notice: null,
    });
    m.lenient = lead;
    expect(await (await get()).json()).toEqual({
      floor: "gbd", orgs: [{ org: "gbd", role: "tl", connected: false }], canPrivateFloors: false, notice: "This org is not connected yet.",
    });
    m.lenient = admin;
    m.devs = new Set();
    expect((await (await get()).json()).canPrivateFloors).toBe(false);
  });

  it("answers while a person is not let in (nothing to switch to), and 401 when nobody is signed in", async () => {
    m.lenient = { denied: "starting" };
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ floor: null, orgs: [], canPrivateFloors: false });
    m.lenient = null;
    expect((await get()).status).toBe(401);
  });
});
