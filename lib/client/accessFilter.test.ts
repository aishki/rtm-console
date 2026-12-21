import { describe, expect, it } from "vitest";
import type { QueueSpot } from "@/lib/engine/accessPlaces";
import type { AccessView, Person } from "@/lib/server/auth/access";
import type { Place } from "@/lib/types";
import { type AccessFilter, NOT_PLACED, NO_FILTER, breakdown, lobsIn, passes, personMatches, placeText, pruned, queuesIn, towersIn } from "./accessFilter";

const P = (tower: string, lob: string): Place => ({ tower, subTower: "Core", lob });
const S = (queue: string, tower: string, lob: string): QueueSpot => ({ queue, tower, lob });
const who = (domainId: string, places: Place[] | null | undefined, spots: QueueSpot[] | null | undefined = places && places.map(x => S(`Q ${x.lob}`, x.tower, x.lob))): Person =>
  ({ domainId, name: null, source: "cgsone", places, spots });

const view: AccessView = {
  admins: [who("AD00001", undefined)],
  seniors: [who("SL00001", undefined)],
  mgrs: [who("MG00001", [P("Provider", "Claims"), P("Member", "Billing")], [S("Q Claims", "Provider", "Claims"), S("Q Claims West", "Provider", "Claims"), S("Q Billing", "Member", "Billing")])],
  tls: [who("TL00001", [P("Provider", "Claims")], [S("Q Claims West", "Provider", "Claims")]), who("TL00002", null)],
  agents: [who("AG00001", [P("Provider", "Claims")]), who("AG00002", [P("Provider", "Eligibility")]), who("AG00003", [], [S("Q Loose", "", "")])],
  history: [],
  managedIn: "cgsone",
};
const f = (x: Partial<AccessFilter>): AccessFilter => ({ ...NO_FILTER, ...x });
const ids = (x: Partial<AccessFilter>) => [...view.mgrs, ...view.tls, ...view.agents].filter(p => passes(p, f(x))).map(p => p.domainId);

describe("access filter", () => {
  it("lists towers, the LOBs in the picked towers, and the queues in the picked towers and LOBs", () => {
    expect(towersIn(view)).toEqual(["Member", "Provider"]);
    expect(lobsIn(view, f({ towers: ["Provider"] }))).toEqual(["Claims", "Eligibility"]);
    expect(lobsIn(view, NO_FILTER)).toEqual(["Billing", "Claims", "Eligibility"]);
    expect(lobsIn(view, f({ towers: [NOT_PLACED] }))).toEqual([]);
    expect(queuesIn(view, f({ lobs: ["Claims"] }))).toEqual(["Q Claims", "Q Claims West"]);
    expect(queuesIn(view, f({ towers: ["Member", "Provider"], lobs: ["Billing", "Eligibility"] }))).toEqual(["Q Billing", "Q Eligibility"]);
    expect(queuesIn(view, f({ towers: [NOT_PLACED] }))).toEqual(["Q Loose"]);
  });

  it("matches any picked value within a list, and all lists on one place", () => {
    expect(ids({ towers: ["Provider"] })).toEqual(["MG00001", "TL00001", "AG00001", "AG00002"]);
    expect(ids({ towers: ["Member", "Provider"], lobs: ["Billing", "Eligibility"] })).toEqual(["MG00001", "AG00002"]);
    expect(ids({ towers: ["Member"], lobs: ["Claims"] })).toEqual([]);
    expect(ids({ towers: [NOT_PLACED] })).toEqual(["TL00002", "AG00003"]);
    expect(ids({ towers: [NOT_PLACED, "Member"] })).toEqual(["MG00001", "TL00002", "AG00003"]);
    expect(ids({ queues: ["Q Claims West"] })).toEqual(["MG00001", "TL00001"]);
    expect(ids({ queues: ["Q Claims West"], lobs: ["Billing"] })).toEqual([]);
    expect(ids({ queues: ["Q Loose"], towers: [NOT_PLACED] })).toEqual(["AG00003"]);
  });

  it("drops LOBs and queues the picked towers no longer offer", () => {
    expect(pruned(view, f({ towers: ["Member"], lobs: ["Claims", "Billing"], queues: ["Q Claims", "Q Billing"] }))).toEqual(f({ towers: ["Member"], lobs: ["Billing"], queues: ["Q Billing"] }));
  });

  it("counts each role by tower and LOB within the filter, then the not placed", () => {
    expect(breakdown(view, NO_FILTER)).toEqual([
      { tower: "Member", lob: "Billing", mgrs: 1, tls: 0, agents: 0, total: 1 },
      { tower: "Provider", lob: "Claims", mgrs: 1, tls: 1, agents: 1, total: 3 },
      { tower: "Provider", lob: "Eligibility", mgrs: 0, tls: 0, agents: 1, total: 1 },
      { tower: NOT_PLACED, lob: "", mgrs: 0, tls: 1, agents: 1, total: 2 },
    ]);
    expect(breakdown(view, f({ towers: ["Member"] }))).toEqual([{ tower: "Member", lob: "Billing", mgrs: 1, tls: 0, agents: 0, total: 1 }]);
    expect(breakdown(view, f({ queues: ["Q Claims West"] }))).toEqual([{ tower: "Provider", lob: "Claims", mgrs: 1, tls: 1, agents: 0, total: 2 }]);
  });

  it("says where someone sits", () => {
    expect(placeText(view.mgrs[0])).toBe("Provider › Claims +1 more");
    expect(placeText(view.tls[1])).toBe("Not on a Genesys floor");
    expect(placeText(view.agents[2])).toBe("No mapped LOB");
    expect(placeText(view.admins[0])).toBeNull();
  });

  it("finds someone by first name, last name, both in any order, or Domain ID", () => {
    const p = { name: "Maria Lourdes Santos", domainId: "AB12345" };
    for (const q of ["maria", "SANTOS", "santos maria", "Santos, Maria", "maria santos", "lourdes", "ab123", "  "]) expect(personMatches(p, q)).toBe(true);
    for (const q of ["mario", "santos jose", "AB9"]) expect(personMatches(p, q)).toBe(false);
    expect(personMatches({ name: null, domainId: "AB12345" }, "ab12345")).toBe(true);
  });
});
