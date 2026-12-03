import { describe, expect, it } from "vitest";
import { emptyData, mergeLedger, mergeMsg } from "./merge";
import type { Instance, QueueCounts, StreamMsg } from "@/lib/types";
import { STREAM_LEDGER_LIMIT } from "@/lib/ledger/constants";

const q = (n: number) => ({ waiting: n }) as unknown as QueueCounts;
const base = { t: 1, agentT: 1, mode: "live", staleFor: 0, replay: null, queue: null, ledger: [], viewerName: null } as const;
const msg = (m: object) => ({ ...base, ...m }) as unknown as StreamMsg;

describe("mergeMsg queues", () => {
  it("merges queuesChanged into the queues it has", () => {
    const prev = { ...emptyData(), queues: { A: q(1), B: q(2) } };
    const next = mergeMsg(prev, msg({ type: "tick", queuesChanged: { B: q(5), C: q(3) } }));
    expect(next.queues).toEqual({ A: q(1), B: q(5), C: q(3) });
  });

  it("keeps the queues when a tick carries none", () => {
    const prev = { ...emptyData(), queues: { A: q(1) } };
    expect(mergeMsg(prev, msg({ type: "tick" })).queues).toBe(prev.queues);
  });

  it("a snapshot's queues replace what it had", () => {
    const prev = { ...emptyData(), queues: { A: q(1), B: q(2) } };
    expect(mergeMsg(prev, msg({ type: "init", queues: { C: q(3) } })).queues).toEqual({ C: q(3) });
  });

  it("a snapshot without queues clears them", () => {
    const prev = { ...emptyData(), queues: { A: q(1) } };
    expect(mergeMsg(prev, msg({ type: "init" })).queues).toEqual({});
  });
});

describe("mergeLedger", () => {
  const row = (n: number): Instance => ({
    n, t: n, agent: `Agent ${n}`, agentId: `agent-${n}`, isFloor: false, team: "Team A",
    rule: "ACW", ruleId: "acw", val: "5m", stage: "nudge", sev: "warn", status: "open",
    ackT: null, strikes: 1, inc: "", cmt: null, cond: "ACW longer than 5m", rev: n,
  });

  it("keeps the newest rows within the stream limit and updates retained entries", () => {
    const rows = Array.from({ length: STREAM_LEDGER_LIMIT + 10 }, (_, i) => row(i + 1));
    const bounded = mergeLedger([], rows);
    expect(bounded).toHaveLength(STREAM_LEDGER_LIMIT);
    expect(bounded[0].n).toBe(rows[rows.length - 1].n);
    expect(bounded[bounded.length - 1].n).toBe(rows[10].n);

    const updated = { ...bounded[0], status: "acked" as const, ackT: bounded[0].t + 20 };
    expect(mergeLedger(bounded, [updated])[0]).toEqual(updated);
    expect(mergeLedger(bounded, [row(1)])).toHaveLength(STREAM_LEDGER_LIMIT);
  });
});
