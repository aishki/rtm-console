import { describe, expect, it } from "vitest";
import { emptyData, mergeLedger, mergeMsg } from "./merge";
import type { Instance, QueueCounts, StreamMsg } from "@/lib/types";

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

describe("the call-out window", () => {
  const r = (n: number, status: "open" | "acked" = "open") => ({ n, status }) as Instance;

  it("keeps the newest `max`, adds new call-outs on top and updates the ones it holds", () => {
    expect(mergeLedger([r(3), r(2), r(1)], [r(5), r(2, "acked")], 3).map(x => [x.n, x.status])).toEqual([[5, "open"], [3, "open"], [2, "acked"]]);
  });

  it("leaves out a changed call-out older than a full window", () => {
    expect(mergeLedger([r(9), r(8)], [r(2, "acked")], 2).map(x => x.n)).toEqual([9, 8]);
  });

  it("takes a changed old call-out while the window is not full: it holds every call-out in the span", () => {
    expect(mergeLedger([r(9)], [r(2, "acked")], 2).map(x => x.n)).toEqual([9, 2]);
  });
});
