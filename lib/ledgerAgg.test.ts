import { describe, expect, it } from "vitest";
import type { Instance } from "@/lib/types";
import { agentBars, buildAggs, emptyAgg, ledgerTotals, mergeAggs, ruleBars } from "./ledgerAgg";

const call = (o: Partial<Instance>): Instance => ({
  n: 1, t: 100, agent: "Lee, Ann - AG10001", agentId: "u-ann", isFloor: false, team: "Team Alpha", rule: "Extended ACW", ruleId: "acw",
  val: "130s", stage: "nudge", sev: "low", status: "open", ackT: null, strikes: 1, inc: "", cmt: null, cond: "", rev: 1, ...o,
} as Instance);

describe("buildAggs", () => {
  it("counts each agent's call-outs by stage and rule, with open, acknowledged and time to acknowledge", () => {
    const aggs = buildAggs([
      call({ n: 3, stage: "lead", status: "acked", ackT: 160 }),
      call({ n: 2, stage: "nudge", rule: "Long hold" }),
      call({ n: 1, stage: "nudge", status: "acked", ackT: 120 }),
      call({ n: 4, agentId: "u-bo", agent: "Tan, Bo - AG10002" }),
    ]);
    expect(aggs.get("u-ann")).toEqual({
      key: "u-ann", agentId: "u-ann", name: "Lee, Ann - AG10001", team: "Team Alpha", stages: [2, 1, 0], open: 1, acked: 2, ackSec: 80,
      rules: { "Extended ACW": [1, 1, 0], "Long hold": [1, 0, 0] },
    });
    expect(aggs.get("u-bo")?.stages).toEqual([1, 0, 0]);
  });

  it("keeps the floor's own call-outs apart, one bucket per team, with no agent", () => {
    const aggs = buildAggs([call({ isFloor: true, agentId: null, agent: "Queue", team: "Claims", stage: "ops" })]);
    expect([...aggs.keys()]).toEqual(["floor:Claims"]);
    expect(aggs.get("floor:Claims")).toMatchObject({ agentId: null, name: "Queue", team: "Claims", stages: [0, 0, 1] });
  });
});

describe("ledgerTotals", () => {
  it("adds up every aggregate, with the mean time to acknowledge", () => {
    const t = ledgerTotals([...buildAggs([
      call({ n: 1, status: "acked", ackT: 130 }), call({ n: 2, agentId: "u-bo", stage: "ops", status: "acked", ackT: 110 }), call({ n: 3, stage: "lead" }),
    ]).values()]);
    expect(t).toEqual({ total: 3, open: 1, acked: 2, byStage: { nudge: 1, lead: 1, ops: 1 }, avgResponse: "20s" });
  });

  it("says — when nothing is acknowledged", () => {
    expect(ledgerTotals([]).avgResponse).toBe("—");
  });
});

describe("mergeAggs", () => {
  it("replaces changed aggregates, adds new ones and drops emptied ones", () => {
    const before = [...buildAggs([call({ n: 1 }), call({ n: 2, agentId: "u-bo" })]).values()];
    const after = mergeAggs(before, [...buildAggs([call({ n: 3 }), call({ n: 1 })]).values(), emptyAgg("u-bo"), ...buildAggs([call({ n: 4, agentId: "u-cy" })]).values()]);
    expect(after.map(a => [a.key, a.stages[0]])).toEqual([["u-ann", 2], ["u-cy", 1]]);
  });
});

describe("chart bars", () => {
  const aggs = () => [...buildAggs([
    call({ n: 1, rule: "Long hold", stage: "lead" }), call({ n: 2 }), call({ n: 3, agentId: "u-bo", agent: "Tan, Bo - AG10002" }),
    call({ n: 4, agentId: "u-bo", agent: "Tan, Bo - AG10002", stage: "ops" }), call({ n: 5, isFloor: true, agentId: null, agent: "Queue", team: "Claims", rule: "Queue backlog" }),
  ]).values()];

  it("ruleBars counts every call-out by rule, biggest first", () => {
    expect(ruleBars(aggs()).map(b => [b.label, b.counts.total, b.counts.ops])).toEqual([["Extended ACW", 3, 1], ["Long hold", 1, 0], ["Queue backlog", 1, 0]]);
  });

  it("agentBars counts each agent's call-outs, leaves the floor out and stops at the cap", () => {
    expect(agentBars(aggs()).map(b => [b.key, b.label, b.counts.total])).toEqual([["u-ann", "Lee, Ann - AG10001", 2], ["u-bo", "Tan, Bo - AG10002", 2]]);
    expect(agentBars(aggs(), 1)).toHaveLength(1);
  });
});
