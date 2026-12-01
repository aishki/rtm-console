import { describe, expect, it } from "vitest";
import type { Agent } from "../types";
import { defaultOrg, floorReady, identify, identifyAcross } from "./identity";
import type { Floor } from "./scope";
import type { OrgRole } from "./identity";

const none = { admins: new Set<string>(), seniors: new Set<string>() };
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

describe("identify", () => {
  it("finds manager, team lead and agent from the floor", () => {
    const f = floor();
    expect(identify(f, "AG30003", none)).toEqual({ role: "mgr", who: "u3" });
    expect(identify(f, "AG20002", none)).toEqual({ role: "tl", who: "u2" });
    expect(identify(f, "AG10001", none)).toEqual({ role: "agent", who: "u1" });
  });
  it("lists win, admin over senior, even with no floor", () => {
    expect(identify(null, "AG99999", { admins: new Set(["AG99999"]), seniors: new Set() })).toEqual({ role: "admin", who: null });
    expect(identify(null, "AG99999", { admins: new Set(), seniors: new Set(["AG99999"]) })).toEqual({ role: "senior", who: null });
    expect(identify(floor(), "AG99999", { admins: new Set(["AG99999"]), seniors: new Set(["AG99999"]) })).toEqual({ role: "admin", who: null });
  });
  it("no access on a loaded floor, starting without one", () => {
    expect(identify(floor(), "AG77777", none)).toBeNull();
    expect(identify(null, "AG77777", none)).toBe("starting");
  });
  it("prefers the Team Lead when two uids share a Domain ID", () => {
    const f = floor({ u9: { name: "Dup, Dee - AG20002", supervisor: "u2" } }, [
      agent("u1", "Lee, Ann - AG10001", 0),
      agent("u9", "Dup, Dee - AG20002", 1),
    ]);
    expect(identify(f, "AG20002", none)).toEqual({ role: "tl", who: "u2" });
  });
  it("takes the first by name when two agents share a Domain ID", () => {
    const f = floor({}, [agent("u8", "Zed, Zoe - AG40004", 0), agent("u7", "Abe, Al - AG40004", 1)]);
    expect(identify(f, "AG40004", none)).toEqual({ role: "agent", who: "u7" });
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

  it("returns every org the person is on, with the role there", () => {
    const r = identifyAcross(
      [{ org: "gbd", floor: tlFloor() }, { org: "specialty", floor: agentFloor() }],
      "AG20002",
      none,
    );
    expect(r).toEqual([
      { org: "gbd", role: "tl", who: "u2" },
      { org: "specialty", role: "agent", who: "a1" },
    ]);
    expect(defaultOrg(r as OrgRole[])).toBe("gbd");
  });
  it("breaks a tie on the first org in ORGS order", () => {
    const r = identifyAcross(
      [{ org: "specialty", floor: agentFloor() }, { org: "gbd", floor: agentFloor() }],
      "AG20002",
      none,
    ) as OrgRole[];
    expect(defaultOrg(r)).toBe("gbd");
  });
  it("a Manager on another org beats a Team Lead", () => {
    const r = identifyAcross(
      [{ org: "commercial", floor: tlFloor() }, { org: "specialty", floor: mgrFloor() }],
      "AG20002",
      none,
    ) as OrgRole[];
    expect(defaultOrg(r)).toBe("specialty");
  });
  it("a Team Lead on a later org beats an agent on an earlier one", () => {
    const r = identifyAcross(
      [{ org: "commercial", floor: agentFloor() }, { org: "gbd", floor: tlFloor() }],
      "AG20002",
      none,
    ) as OrgRole[];
    expect(defaultOrg(r)).toBe("gbd");
  });
  it("a listed admin is on all three orgs, connected or not", () => {
    const r = identifyAcross([], "AG99999", { admins: new Set(["AG99999"]), seniors: new Set(["AG99999"]) });
    expect(r).toEqual([
      { org: "commercial", role: "admin", who: null },
      { org: "gbd", role: "admin", who: null },
      { org: "specialty", role: "admin", who: null },
    ]);
  });
  it("a listed senior leader is on all three orgs", () => {
    const r = identifyAcross([], "AG99999", { admins: new Set(), seniors: new Set(["AG99999"]) }) as OrgRole[];
    expect(r.map(x => x.role)).toEqual(["senior", "senior", "senior"]);
  });
  it("null when nobody is found on ready floors", () => {
    expect(identifyAcross([{ org: "gbd", floor: tlFloor() }, { org: "specialty", floor: agentFloor() }], "AG77777", none)).toBeNull();
  });
  it("starting when nobody is found and a floor is missing or not ready", () => {
    expect(identifyAcross([{ org: "gbd", floor: null }], "AG77777", none)).toBe("starting");
    expect(
      identifyAcross([{ org: "gbd", floor: { org: [], agents: [], people: {} } }, { org: "specialty", floor: tlFloor() }], "AG77777", none),
    ).toBe("starting");
  });
  it("found on a ready floor wins even while another floor is starting", () => {
    const r = identifyAcross([{ org: "gbd", floor: null }, { org: "specialty", floor: tlFloor() }], "AG20002", none);
    expect(r).toEqual([{ org: "specialty", role: "tl", who: "u2" }]);
  });
});
