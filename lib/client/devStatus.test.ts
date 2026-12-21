import { describe, expect, it } from "vitest";
import type { DevStatus, OrgStatus } from "@/lib/server/devStatus";
import { changes } from "./devStatus";

const org = (o: Partial<OrgStatus> = {}): OrgStatus => ({
  org: "commercial", name: "Anthem Commercial", region: "US East", token: true, tokenSavedAt: "2026-12-17T13:00:00.000Z", tokenSavedBy: null, tokenUser: null, tokenOrg: null, lastHeardAt: null, tokenExpiredAt: null, tokenLives: [], queues: null,
  running: true, feed: "gencloud", staleFor: 0, agentsLoading: false, agents: 120, open: 4, acked: 2, ...o,
});
const status = (o: Partial<DevStatus> = {}, orgs: OrgStatus[] = [org()]): DevStatus => ({
  at: "2026-12-17T14:00:00.000Z",
  server: { startedAt: "2026-12-17T08:00:00.000Z", rssMb: 300, heapMb: 120, node: "v22.0.0", commit: "abc1234", store: "postgres" },
  orgs, otherOrgs: [], noOrg: [], streams: { open: 3, opened: 10, sent: [] },
  writes: { queued: 0, failing: 0, dropped: 0, lastProblem: null }, db: null, dbError: null, ...o,
});

describe("changes", () => {
  it("says where things stand on the first reading", () => {
    const lines = changes(null, status({}, [org(), org({ org: "gbd", name: "Anthem GBD", token: false })]));
    expect(lines.map(l => [l.kind, l.src])).toEqual([["info", "status"], ["ok", "feed.com"], ["info", "feed.gbd"]]);
    expect(lines[0].at).toBe("09:00:00");
  });
  it("is quiet when nothing changed", () => {
    expect(changes(status(), status())).toEqual([]);
  });
  it("reports a feed going silent and coming back, and a replaced token", () => {
    const silent = status({}, [org({ staleFor: 45 })]);
    expect(changes(status(), silent).map(l => [l.kind, l.msg])).toEqual([["warn", "feed silent for 45s"]]);
    const back = status({}, [org({ tokenSavedAt: "2026-12-17T14:00:00.000Z" })]);
    expect(changes(silent, back).map(l => l.msg)).toEqual(["token replaced · feed reconnecting", "feed is back"]);
  });
  it("reports a dropped write as an error and a retry as a retry", () => {
    const problem = (at: string, dropped: number) => status({ writes: { queued: 2, failing: 1, dropped, lastProblem: { at, text: "insert failed" } } });
    expect(changes(status(), problem("2026-12-17T13:59:50.000Z", 0))[0].kind).toBe("retry");
    expect(changes(problem("2026-12-17T13:59:50.000Z", 0), problem("2026-12-17T13:59:58.000Z", 1))[0].kind).toBe("error");
  });
  it("notices a server restart", () => {
    const restarted = status({ server: { ...status().server, startedAt: "2026-12-17T13:58:00.000Z" } });
    expect(changes(status(), restarted).map(l => l.msg)).toEqual(["the server restarted"]);
  });
});

describe("data out", () => {
  it("prices today's bytes at the per-GB rate", async () => {
    const { DATA_OUT_USD_PER_GB, dataOutCost, sentToday } = await import("./devStatus");
    expect(dataOutCost(1024 ** 3)).toBeCloseTo(DATA_OUT_USD_PER_GB);
    // 14:00 UTC on 17 Dec is 09:00 in New York: only that day's bytes count.
    const s = status({ streams: { open: 1, opened: 1, sent: [{ day: "2026-12-16", bytes: 900 }, { day: "2026-12-17", bytes: 42 }] } });
    expect(sentToday(s)).toBe(42);
    expect(sentToday(status({ streams: { open: 0, opened: 0, sent: [{ day: "2026-12-16", bytes: 900 }] } }))).toBe(0);
  });
});
