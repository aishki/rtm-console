import { describe, expect, it } from "vitest";
import { otherOrgQueues, queueNamesFor } from "./orgs";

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
});
