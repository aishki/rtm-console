import { describe, expect, it } from "vitest";
import type { Instance } from "@/lib/types";
import type { EngineState } from "@/lib/engine/escalation";
import { changedSince, incidentsPrint } from "./tickShared";

const inst = (n: number, rev: number) => ({ n, rev }) as Instance;
/** Newest first by n; instance 1 was acknowledged last (rev 9). */
const S = { ledger: [inst(4, 4), inst(3, 3), inst(2, 2), inst(1, 9)], incidents: [{ inc: "INC-1" }] } as unknown as EngineState;

describe("changedSince", () => {
  it("returns only entries with a newer rev, newest first, even when an old n changed", () => {
    expect(changedSince(S, { toasts: [], nudges: [] }, 3).map(r => r.n)).toEqual([4, 1]);
  });
  it("is worked out once per batch and rev", () => {
    const b = { toasts: [], nudges: [] };
    expect(changedSince(S, b, 2)).toBe(changedSince(S, b, 2));
    expect(changedSince(S, b, 4)).not.toBe(changedSince(S, b, 2));
    expect(changedSince(S, b, 4).map(r => r.n)).toEqual([1]);
  });
  it("starts again on the next batch", () => {
    const a = changedSince(S, { toasts: [], nudges: [] }, 2);
    expect(changedSince(S, { toasts: [], nudges: [] }, 2)).not.toBe(a);
  });
});

describe("incidentsPrint", () => {
  it("is the incident list as JSON, once per batch", () => {
    const b = { toasts: [], nudges: [] };
    expect(incidentsPrint(S, b)).toBe(JSON.stringify(S.incidents));
    expect(incidentsPrint({ ...S, incidents: [] } as unknown as EngineState, b)).toBe(JSON.stringify(S.incidents));
  });
});
