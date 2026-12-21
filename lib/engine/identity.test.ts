import { describe, expect, it } from "vitest";
import type { Agent } from "../types";
import { type AccessLists, defaultOrg, floorReady, groupRole, identify, identifyAcross } from "./identity";
import type { Floor } from "./scope";
import type { OrgRole } from "./identity";

const none: AccessLists = { admins: new Set(), seniors: new Set(), mgrs: new Set(), tls: new Set(), agents: new Set() };
const lists = (over: Partial<Record<keyof AccessLists, string[]>>): AccessLists =>
  ({ ...none, ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, new Set(v)])) });
const agent = (uid: string, name: string, id: number): Agent => ({ id, uid, name }) as Agent;

const floor = (extra: Partial<Floor["people"]> = {}, agents: Agent[] = [agent("u1", "Lee, Ann - AG10001", 0)]): Floor => ({
  org: [],
  agents,
  people: {
    u1: { name: "Lee, Ann - AG10001", supervisor: "u2" },
    u2: { name: "Tan, Bo - AG20002", supervisor: "u3" },
    u3: { name: "Cruz, Cy - AG30003", supervisor: null },
    ...extra,
  },
});

describe("groupRole", () => {
  it("is the highest group the Domain ID is in, or null when in none", () => {
    expect(groupRole("AG1", lists({ agents: ["AG1"], tls: ["AG1"] }))).toBe("tl");
    expect(groupRole("AG1", lists({ agents: ["AG1"], admins: ["AG1"] }))).toBe("admin");
    expect(groupRole("AG1", lists({ seniors: ["AG1"], mgrs: ["AG1"] }))).toBe("senior");
    expect(groupRole("AG1", lists({ agents: ["AG2"] }))).toBeNull();
  });
});

describe("identify", () => {
  it("nobody in a group gets in, whatever Genesys says", () => {
    const f = floor();
    expect(identify(f, "AG30003", none)).toBeNull();
    expect(identify(f, "AG20002", none)).toBeNull();
    expect(identify(f, "AG10001", none)).toBeNull();
    // Not even waiting for a floor: the answer is already no.
    expect(identify(null, "AG10001", none)).toBeNull();
  });
  it("the group sets the role; the floor gives the uid", () => {
    const f = floor();
    expect(identify(f, "AG30003", lists({ mgrs: ["AG30003"] }))).toEqual({ role: "mgr", who: "u3" });
    expect(identify(f, "AG20002", lists({ tls: ["AG20002"] }))).toEqual({ role: "tl", who: "u2" });
    expect(identify(f, "AG10001", lists({ agents: ["AG10001"] }))).toEqual({ role: "agent", who: "u1" });
    // A Genesys Team Lead in rtmagents signs in as an agent; a Genesys agent in rtmteamleads as a Team Lead (with no reports).
    expect(identify(f, "AG20002", lists({ agents: ["AG20002"] }))).toEqual({ role: "agent", who: "u2" });
    expect(identify(f, "AG10001", lists({ tls: ["AG10001"] }))).toEqual({ role: "tl", who: "u1" });
  });
  it("Admins and Senior Leaders need no floor, admin over senior", () => {
    expect(identify(null, "AG99999", lists({ admins: ["AG99999"] }))).toEqual({ role: "admin", who: null });
    expect(identify(null, "AG99999", lists({ seniors: ["AG99999"] }))).toEqual({ role: "senior", who: null });
    expect(identify(floor(), "AG99999", lists({ admins: ["AG99999"], seniors: ["AG99999"] }))).toEqual({ role: "admin", who: null });
  });
  it("a group member not on a loaded floor has no access there; starting without one", () => {
    expect(identify(floor(), "AG77777", lists({ agents: ["AG77777"] }))).toBeNull();
    expect(identify(null, "AG77777", lists({ agents: ["AG77777"] }))).toBe("starting");
  });
  it("looks among people of the group's role first when two uids share a Domain ID", () => {
    const f = floor({ u9: { name: "Dup, Dee - AG20002", supervisor: "u2" } }, [
      agent("u1", "Lee, Ann - AG10001", 0),
      agent("u9", "Dup, Dee - AG20002", 1),
    ]);
    expect(identify(f, "AG20002", lists({ tls: ["AG20002"] }))).toEqual({ role: "tl", who: "u2" });
    expect(identify(f, "AG20002", lists({ agents: ["AG20002"] }))).toEqual({ role: "agent", who: "u9" });
  });
  it("takes the first by name when two agents share a Domain ID", () => {
    const f = floor({}, [agent("u8", "Zed, Zoe - AG40004", 0), agent("u7", "Abe, Al - AG40004", 1)]);
    expect(identify(f, "AG40004", lists({ agents: ["AG40004"] }))).toEqual({ role: "agent", who: "u7" });
  });
});

describe("floorReady", () => {
  it("needs an agent or a person", () => {
    expect(floorReady(null)).toBe(false);
    expect(floorReady({ org: [], agents: [], people: {} })).toBe(false);
    expect(floorReady({ org: [], agents: [], people: { u: { name: "x", supervisor: null } } })).toBe(true);
    expect(floorReady(floor())).toBe(true);
  });
});

describe("identifyAcross", () => {
  // Team Lead AG20002 on this floor
  const tlFloor = (): Floor => floor();
  // AG20002 as a plain agent on this floor
  const agentFloor = (): Floor => ({
    org: [],
    agents: [agent("a1", "Tan, Bo - AG20002", 0)],
    people: { a1: { name: "Tan, Bo - AG20002", supervisor: "m1" }, m1: { name: "Boss, Al - AG50005", supervisor: null } },
  });
  // AG20002 as a Manager on this floor
  const mgrFloor = (): Floor => ({
    org: [],
    agents: [agent("a1", "Lee, Ann - AG10001", 0)],
    people: {
      a1: { name: "Lee, Ann - AG10001", supervisor: "t1" },
      t1: { name: "Kim, Di - AG60006", supervisor: "m1" },
      m1: { name: "Tan, Bo - AG20002", supervisor: null },
    },
  });

  const tl = lists({ tls: ["AG20002"] });

  it("returns every org the person is found on, all with their group's role", () => {
    const r = identifyAcross(
      [{ org: "gbd", floor: tlFloor() }, { org: "specialty", floor: agentFloor() }],
      "AG20002",
      tl,
    );
    expect(r).toEqual([
      { org: "gbd", role: "tl", who: "u2" },
      { org: "specialty", role: "tl", who: "a1" },
    ]);
    expect(defaultOrg(r as OrgRole[])).toBe("gbd");
  });
  it("breaks a tie on the first org in ORGS order", () => {
    const r = identifyAcross(
      [{ org: "specialty", floor: mgrFloor() }, { org: "gbd", floor: agentFloor() }],
      "AG20002",
      tl,
    ) as OrgRole[];
    expect(defaultOrg(r)).toBe("gbd");
  });
  it("in no group: null, even before the floors load", () => {
    expect(identifyAcross([{ org: "gbd", floor: tlFloor() }], "AG20002", none)).toBeNull();
    expect(identifyAcross([{ org: "gbd", floor: null }], "AG20002", none)).toBeNull();
  });
  it("an admin is on every org, connected or not", () => {
    const r = identifyAcross([], "AG99999", lists({ admins: ["AG99999"], seniors: ["AG99999"] }));
    expect(r).toEqual([
      { org: "commercial", role: "admin", who: null },
      { org: "gbd", role: "admin", who: null },
      { org: "specialty", role: "admin", who: null },
      { org: "ingenio", role: "admin", who: null },
      { org: "caremore", role: "admin", who: null },
    ]);
  });
  it("a senior leader is on every org", () => {
    const r = identifyAcross([], "AG99999", lists({ seniors: ["AG99999"] })) as OrgRole[];
    expect(r.map(x => x.role)).toEqual(["senior", "senior", "senior", "senior", "senior"]);
  });
  it("null when a group member is found on no ready floor", () => {
    expect(identifyAcross([{ org: "gbd", floor: tlFloor() }, { org: "specialty", floor: agentFloor() }], "AG77777", lists({ agents: ["AG77777"] }))).toBeNull();
  });
  it("starting when a group member is not found and a floor is missing or not ready", () => {
    const l = lists({ agents: ["AG77777"] });
    expect(identifyAcross([{ org: "gbd", floor: null }], "AG77777", l)).toBe("starting");
    expect(
      identifyAcross([{ org: "gbd", floor: { org: [], agents: [], people: {} } }, { org: "specialty", floor: tlFloor() }], "AG77777", l),
    ).toBe("starting");
  });
  it("found on a ready floor wins even while another floor is starting", () => {
    const r = identifyAcross([{ org: "gbd", floor: null }, { org: "specialty", floor: tlFloor() }], "AG20002", tl);
    expect(r).toEqual([{ org: "specialty", role: "tl", who: "u2" }]);
  });
});
