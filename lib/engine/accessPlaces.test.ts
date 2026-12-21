import { describe, expect, it } from "vitest";
import type { Agent, Place } from "@/lib/types";
import { reachByDomainId } from "./accessPlaces";
import type { People } from "./scope";

const P = (tower: string, lob: string, subTower = "Core"): Place => ({ tower, subTower, lob });
const agent = (id: number, uid: string, name: string, place?: Place) => ({ id, uid, name, place }) as Agent;

describe("reachByDomainId", () => {
  const people: People = {
    a1: { name: "Rowan Vale - AG10001", supervisor: "t1" },
    a2: { name: "Juno Park - AG10002", supervisor: "t1" },
    a3: { name: "Ezra Moss - AG10003", supervisor: "t2" },
    t1: { name: "Tess Lark - TL20001", supervisor: "m1" },
    t2: { name: "Omar Reed - TL20002", supervisor: "m1" },
    m1: { name: "Mina Holt - MG30001", supervisor: null },
  };
  const floor = {
    people,
    agents: [
      agent(0, "a1", "Rowan Vale - AG10001", P("Provider", "Claims")),
      agent(1, "a2", "Juno Park - AG10002", P("Provider", "Claims")),
      agent(2, "a3", "Ezra Moss - AG10003", P("Member", "Billing")),
    ],
    members: { "Q Claims East": [0, 1], "Q Claims West": [1], "Q Billing": [2] },
  };

  it("gives agents their own place and queues, and leaders everything below them, once each", () => {
    const m = reachByDomainId([{ floor }]);
    expect(m.get("AG10001")).toEqual({ places: [P("Provider", "Claims")], spots: [{ queue: "Q Claims East", tower: "Provider", lob: "Claims" }] });
    expect(m.get("TL20001")?.spots.map(s => s.queue)).toEqual(["Q Claims East", "Q Claims West"]);
    expect(m.get("TL20002")?.places).toEqual([P("Member", "Billing")]);
    expect(m.get("MG30001")?.places).toEqual([P("Provider", "Claims"), P("Member", "Billing")]);
    expect(m.get("MG30001")?.spots.map(s => s.queue)).toEqual(["Q Claims East", "Q Claims West", "Q Billing"]);
  });

  it("someone on a floor with nothing mapped gets empty places, keeps queues untagged; someone on no floor is missing", () => {
    const bare = { people: { x: { name: "Ivy Cole - AG40001", supervisor: null } }, agents: [agent(0, "x", "Ivy Cole - AG40001")], members: { "Q Loose": [0] } };
    const m = reachByDomainId([{ floor: bare }, { floor: null }]);
    expect(m.get("AG40001")).toEqual({ places: [], spots: [{ queue: "Q Loose", tower: "", lob: "" }] });
    expect(m.has("AG99999")).toBe(false);
  });

  it("joins orgs", () => {
    const other = { people: {}, agents: [agent(0, "b1", "Rowan Vale - AG10001", P("Specialty", "Dental"))] };
    expect(reachByDomainId([{ floor }, { floor: other }]).get("AG10001")?.places).toEqual([P("Provider", "Claims"), P("Specialty", "Dental")]);
  });
});
