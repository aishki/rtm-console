import { describe, expect, it } from "vitest";
import { noOrgQueues, orgsWithChangedQueues, otherOrgQueues, queueNamesFor } from "./orgs";

describe("an org's queues", () => {
  const rows = [
    { tower: "T", subTower: "S", lob: "L", queue: "COM_1", org: "Anthem Commercial" },
    { tower: "T", subTower: "S", lob: "L", queue: "GBD_1", org: "Anthem GBD" },
    { tower: "T", subTower: "S", lob: "L", queue: "GBD_2", org: "anthem-gbd" },
    { tower: "T", subTower: "S", lob: "L", queue: "ANY_1" },
  ];

  it("are the queue map rows its Org column names, ignoring case and punctuation, plus rows with no Org", () => {
    expect(queueNamesFor(rows, "gbd")).toEqual(["GBD_1", "GBD_2", "ANY_1"]);
    expect(queueNamesFor(rows, "commercial")).toEqual(["COM_1", "ANY_1"]);
    expect(queueNamesFor(rows, "specialty")).toEqual(["ANY_1"]);
  });

  it("include Ingenio's and Caremore's, however the sheet spells them", () => {
    const row = (queue: string, org: string) => ({ tower: "T", subTower: "S", lob: "L", queue, org });
    const west = [row("I_1", "Anthem-Ingenio"), row("I_2", "anthem ingenio"), row("C_1", "CareMore")];
    expect(queueNamesFor(west, "ingenio")).toEqual(["I_1", "I_2"]);
    expect(queueNamesFor(west, "caremore")).toEqual(["C_1"]);
    expect(otherOrgQueues(west)).toEqual([]);
  });

  it("finds rows for orgs the console does not watch, grouped by org, biggest first", () => {
    const row = (queue: string, org?: string) => ({ tower: "T", subTower: "S", lob: "L", queue, org });
    expect(otherOrgQueues([
      ...rows, row("OTH_B", "Other Org"), row("OTH_A", "other-org"), row("oth_a ", "OTHER ORG"), row("ELS_1", "Elsewhere"), row("X_1", " "),
    ])).toEqual([
      { org: "Other Org", queues: ["OTH_A", "OTH_B"] },
      { org: "Elsewhere", queues: ["ELS_1"] },
    ]);
    expect(otherOrgQueues(rows)).toEqual([]);
  });

  it("finds rows with a blank Org, each queue once, A to Z", () => {
    const row = (queue: string, org?: string) => ({ tower: "T", subTower: "S", lob: "L", queue, org });
    expect(noOrgQueues([...rows, row("B_1 "), row("b_1"), row("A_1", " "), row("OTH", "Other Org")])).toEqual(["A_1", "ANY_1", "B_1"]);
    expect(noOrgQueues([row("COM_1", "Anthem Commercial")])).toEqual([]);
  });
});

describe("the orgs whose queues an upload changes", () => {
  const row = (queue: string, org?: string, lob = "L") => ({ tower: "T", subTower: "S", lob, queue, org });

  it("are the ones a queue leaves when its blank Org is filled in", () => {
    expect(orgsWithChangedQueues([row("Q1"), row("G1", "Anthem GBD")], [row("Q1", "Anthem Commercial"), row("G1", "Anthem GBD")])).toEqual(["gbd", "specialty", "ingenio", "caremore"]);
  });
  it("are both orgs when a queue moves between them", () => {
    expect(orgsWithChangedQueues([row("Q1", "Anthem Commercial")], [row("Q1", "Anthem GBD")])).toEqual(["commercial", "gbd"]);
  });
  it("are the org a queue is added to or removed from", () => {
    expect(orgsWithChangedQueues([], [row("Q1", "Anthem Specialty")])).toEqual(["specialty"]);
    expect(orgsWithChangedQueues([row("Q1", "Anthem Specialty")], [])).toEqual(["specialty"]);
  });
  it("are none when only the LOB, the order or the spelling changes", () => {
    expect(orgsWithChangedQueues([row("Q1", "Anthem GBD"), row("Q2", "Anthem GBD")], [row("q2 ", "anthem-gbd", "New"), row("Q1", "Anthem GBD")])).toEqual([]);
  });
});
