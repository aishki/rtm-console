import { describe, expect, it } from "vitest";
import type { Instance } from "@/lib/types";
import { summarizeLedger } from "./summary";

const row = (n: number, stage: Instance["stage"], status: Instance["status"], ackT: number | null): Instance => ({
  n, t: n * 100, agent: `Agent ${n}`, agentId: `agent-${n}`, isFloor: false, team: "Team A",
  rule: "ACW", ruleId: "acw", val: "5m", stage, sev: "warn", status, ackT,
  strikes: 1, inc: "", cmt: null, cond: "ACW longer than 5m", rev: n,
});

describe("summarizeLedger", () => {
  it("calculates exact full-ledger stage, open, and response totals", () => {
    expect(summarizeLedger([
      row(1, "nudge", "open", 130),
      row(2, "lead", "acked", 260),
      row(3, "ops", "open", null),
    ])).toEqual({
      total: 3,
      open: 2,
      acknowledged: 2,
      avgResponseSeconds: 45,
      byStage: { nudge: 1, lead: 1, ops: 1 },
    });
  });

  it("returns no average when no call-out has been acknowledged", () => {
    expect(summarizeLedger([row(1, "nudge", "open", null)]).avgResponseSeconds).toBeNull();
  });
});
