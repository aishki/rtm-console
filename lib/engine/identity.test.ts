import { describe, expect, it } from "vitest";
import type { Agent } from "../types";
import { floorReady, identify } from "./identity";
import type { Floor } from "./scope";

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
