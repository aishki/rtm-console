import { describe, expect, it } from "vitest";
import { createEngine } from "@/lib/engine/engine";
import type { Instance } from "@/lib/types";
import { ledgerPage } from "./ledgerPage";

function floor() {
  const e = createEngine({});
  e.reset({ t: 8 * 3600 });
  const S = e.S;
  S.people = { "u-ann": { name: "Lee, Ann - AG10001", supervisor: "u-tl" }, "u-bo": { name: "Tan, Bo - AG10002", supervisor: "u-tl2" } } as never;
  for (let n = 1; n <= 7; n++) {
    const ann = n <= 5;
    S.ledger.unshift({
      n, t: n, agent: ann ? "Lee, Ann - AG10001" : "Tan, Bo - AG10002", agentId: ann ? "u-ann" : "u-bo", isFloor: false, team: ann ? "Alpha" : "Beta",
      rule: "Extended ACW", ruleId: "acw", val: "", stage: n % 2 ? "nudge" : "lead", sev: "low", status: "open", ackT: null, strikes: 1, inc: "", cmt: null, cond: "", rev: ++S.rev,
    } as unknown as Instance);
  }
  return S;
}

describe("ledgerPage", () => {
  it("is one page of the viewer's span, newest first, with how many match and how many are in the span", () => {
    const r = ledgerPage(floor(), { role: "tl", who: "u-tl" }, { q: "", queues: [] }, 2, 25);
    expect(r.total).toBe(5);
    expect(r.matching).toBe(5);
    expect(r.slice).toEqual({ page: 1, pages: 1, from: 0, to: 5 });
    expect(r.rows.map(x => x.n)).toEqual([5, 4, 3, 2, 1]);
  });

  it("applies the screen's search and filters, and pages through what is left", () => {
    const S = floor();
    const r = ledgerPage(S, { role: "admin", who: null }, { q: "", queues: [], stage: "nudge" }, 1, 25);
    expect(r.rows.map(x => x.n)).toEqual([7, 5, 3, 1]);
    expect([r.matching, r.total]).toEqual([4, 7]);
    expect(ledgerPage(S, { role: "admin", who: null }, { q: "AG10002", queues: [] }, 1, 25).rows.map(x => x.n)).toEqual([7, 6]);
  });

  it("reads an unknown page size as the smallest", () => {
    expect(ledgerPage(floor(), { role: "admin", who: null }, { q: "", queues: [] }, 1, 9999).slice.to).toBe(7);
  });
});
