import { describe, expect, it } from "vitest";
import { emptyData, mergeMsg } from "./merge";
import type { QueueCounts, StreamMsg } from "@/lib/types";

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
