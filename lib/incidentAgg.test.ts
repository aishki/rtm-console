import { describe, expect, it } from "vitest";
import type { Incident } from "@/lib/types";
import { buildIncidentAggs, incidentTotals, mergeIncidentAggs } from "./incidentAgg";

const I = (agentId: string, rule: string, instances: number, status = "Open", team = "Alpha") => ({ agentId, agent: `Name ${agentId}`, rule, instances, status, team }) as Incident;

describe("incident counts", () => {
  // Newest first.
  const list = [I("b", "Short call", 3), I("a", "Long hold", 5, "Closed", "Beta"), I("a", "Extended ACW", 3), I("a", "Long hold", 4)];

  it("adds up each agent's incidents, the agent with the newest one first", () => {
    const aggs = [...buildIncidentAggs(list, { a: 7 }).values()];
    expect(aggs).toEqual([
      { agentId: "b", name: "Name b", total: 1, open: 1, rules: { "Short call": [1, 1, 3] }, teams: { Alpha: 1 }, seq: 4, rev: 0 },
      { agentId: "a", name: "Name a", total: 3, open: 2, rules: { "Long hold": [2, 1, 5], "Extended ACW": [1, 1, 3] }, teams: { Beta: 1, Alpha: 2 }, seq: 3, rev: 7 },
    ]);
    expect(Object.keys(aggs[1].rules)).toEqual(["Long hold", "Extended ACW"]);
    expect(incidentTotals(aggs)).toEqual({ total: 4, open: 3 });
  });

  it("merges a change into the same order a fresh build gives", () => {
    const before = [...buildIncidentAggs(list).values()];
    const after = buildIncidentAggs([I("c", "Short call", 3), I("a", "Short call", 3), ...list]);
    expect(mergeIncidentAggs(before, [after.get("a")!, after.get("c")!])).toEqual([...after.values()]);
    expect(mergeIncidentAggs(before, [])).toBe(before);
  });
});
