import { afterEach, describe, expect, it } from "vitest";
import type { AgentState, NudgeEvent, RosterAgent, Team } from "@/lib/types";
import { createEngine } from "@/lib/engine/engine";
import type { AckVia, Recorder } from "@/lib/engine/record";
import { teamLines } from "@/lib/feed/teamLines";
import { TEST_MAX_OPEN, ackNudge, ackTest, keyKind, openNudges, parseDomain, parseRemarks, resetTest, seedTest, testNudges } from "./desktop";

const ORG: Team[] = [{ team: "Team Alpha", tl: "Rina Velasco", mgr: "Ava Santiago", lob: "PAP Intake" }];
const AMARA = "u-amara", JOSH = "u-josh";
const ROSTER: RosterAgent[] = [
  { uid: AMARA, name: "Reyes, Amara - AH35246", team: "Team Alpha", state: "avail" },
  { uid: JOSH, name: "Lim, Joshua - AG10001", team: "Team Alpha", state: "avail" },
];

function setup() {
  const acks: { ns: number[]; via: AckVia; who: string | null }[] = [];
  // Only acknowledgements matter here: every other record call does nothing.
  const record = new Proxy({}, {
    get: (_, k) => k === "acked" ? (recs: { n: number }[], by: { who: string | null } | null, via: AckVia) => acks.push({ ns: recs.map(r => r.n), via, who: by?.who ?? null }) : () => {},
  }) as Recorder;
  const sent = new Map<number, NudgeEvent>();
  let published = 0;
  const engine = createEngine({ nudge: e => sent.set(e.n, e) }, { year: () => 2026, record });
  engine.reset({ t: 8 * 3600 });
  engine.ingest.onRoster({ org: ORG, agents: ROSTER, people: teamLines(ORG, ROSTER, "") });
  const run = (s: number) => { for (let i = 0; i < s; i++) { engine.ingest.onHeartbeat(); engine.tick(); } };
  const episode = (uid: string, state: AgentState, s: number) => { engine.ingest.onAgentState({ uid, state }); run(s + 1); engine.ingest.onAgentState({ uid, state: "avail" }); run(1); };
  const rt = { engine, nudgeOf: (n: number) => sent.get(n), publish: () => { published++; } };
  return { rt, engine, episode, acks, sent, published: () => published };
}

describe("keys and input", () => {
  it("tells the live key from the test key, and matches nothing when unset or wrong", () => {
    const keys = { live: "live-key-0123456789abcdefgh", test: "test-key-0123456789abcdefgh" };
    expect(keyKind(keys.live, keys)).toBe("live");
    expect(keyKind(keys.test, keys)).toBe("test");
    expect(keyKind("nope", keys)).toBeNull();
    expect(keyKind(null, keys)).toBeNull();
    expect(keyKind("", {})).toBeNull();
    expect(keyKind("anything", {})).toBeNull();
  });

  it("takes a Domain ID in any case, with spaces around it", () => {
    expect(parseDomain(" ah35246 ")).toBe("AH35246");
    for (const bad of [null, undefined, "", "US\\AH35246", "AH35246.US", "A1", 35246]) expect(parseDomain(bad)).toBeNull();
  });

  it("treats blank remarks as none and refuses long ones", () => {
    expect(parseRemarks(undefined)).toBeNull();
    expect(parseRemarks("   ")).toBeNull();
    expect(parseRemarks(" complex case ")).toBe("complex case");
    expect(parseRemarks("x".repeat(141))).toMatchObject({ status: 400 });
    expect(parseRemarks(42)).toMatchObject({ status: 400 });
  });
});

describe("open nudges", () => {
  it("lists only the agent's open nudges, oldest first, worded as the web pop-up", () => {
    const { rt, episode, sent } = setup();
    episode(AMARA, "acw", 120);
    episode(JOSH, "acw", 120);
    episode(AMARA, "auxp", 300);
    const list = openNudges(rt, "AH35246");
    expect(list).toHaveLength(2);
    expect(list[0]!.rule).toMatch(/ACW/i);
    expect(list[1]!.rule).toMatch(/Aux/i);
    expect(list[0]!.id).toBeLessThan(list[1]!.id);
    expect(list[0]).toMatchObject({ usdomain: "AH35246", title: "Amara, quick heads up", prompt: sent.get(list[0]!.id)!.body, status: "open", remarks: null });
    expect(openNudges(rt, "AG10001")).toHaveLength(1);
  });

  it("has nothing for a Domain ID that is not on the floor", () => {
    const { rt, episode } = setup();
    episode(AMARA, "acw", 120);
    expect(openNudges(rt, "ZZ99999")).toEqual([]);
  });

  it("leaves out call-outs that went to leaders only", () => {
    const { rt, episode } = setup();
    for (let i = 0; i < 3; i++) episode(AMARA, "acw", 120);
    // Strike 1 nudges the agent; strike 2 goes to the TL and strike 3 to Ops.
    expect(openNudges(rt, "AH35246")).toHaveLength(1);
  });

  it("words a nudge again when the one sent is gone (after a restart)", () => {
    const { rt, episode, sent } = setup();
    episode(AMARA, "auxb", 900);
    sent.clear();
    const [x] = openNudges(rt, "AH35246");
    expect(x!.prompt).toMatch(/^Your break has run/);
  });
});

describe("acknowledging", () => {
  it("acks through the engine as the agent, via desktop, saves the remarks and publishes", () => {
    const { rt, engine, episode, acks, published } = setup();
    episode(AMARA, "acw", 120);
    const [x] = openNudges(rt, "AH35246");
    const res = ackNudge(rt, "AH35246", x!.id, "member asked to hold");
    expect(res).toMatchObject({ nudge: { id: x!.id, status: "acked", remarks: "member asked to hold", already_acked: false } });
    expect(engine.S.ledger.find(r => r.n === x!.id)).toMatchObject({ status: "acked", cmt: "member asked to hold" });
    expect(acks).toEqual([{ ns: [x!.id], via: "desktop", who: AMARA }]);
    expect(published()).toBe(1);
    expect(openNudges(rt, "AH35246")).toEqual([]);
  });

  it("succeeds again for a nudge already acknowledged, without a second ack", () => {
    const { rt, episode, acks } = setup();
    episode(AMARA, "acw", 120);
    const [x] = openNudges(rt, "AH35246");
    ackNudge(rt, "AH35246", x!.id, "first reason");
    expect(ackNudge(rt, "AH35246", x!.id, "late reason")).toMatchObject({ nudge: { status: "acked", remarks: "first reason", already_acked: true } });
    expect(acks).toHaveLength(1);
  });

  it("will not ack another agent's nudge, a leader-only call-out or an unknown id", () => {
    const { rt, episode } = setup();
    episode(JOSH, "acw", 120);
    for (let i = 0; i < 3; i++) episode(AMARA, "auxp", 300);
    const josh = openNudges(rt, "AG10001")[0]!.id;
    const toTl = rt.engine.S.ledger.find(r => r.agentId === AMARA && r.stage === "lead")!.n;
    for (const id of [josh, toTl, 99999]) expect(ackNudge(rt, "AH35246", id, null)).toMatchObject({ status: 404 });
    expect(rt.engine.S.ledger.find(r => r.n === josh)!.status).toBe("open");
  });
});

describe("the test list", () => {
  afterEach(resetTest);

  it("seeds several open nudges per Domain ID and acks them one at a time", () => {
    const seeded = seedTest("AH35246", 3);
    expect(Array.isArray(seeded) && seeded.map(x => x.status)).toEqual(["open", "open", "open"]);
    expect(testNudges("AG10001")).toEqual([]);
    const [a, b, c] = testNudges("AH35246");
    expect(ackTest("AH35246", b!.id, "testing")).toMatchObject({ nudge: { id: b!.id, status: "acked", remarks: "testing", already_acked: false } });
    expect(testNudges("AH35246").map(x => x.id)).toEqual([a!.id, c!.id]);
    expect(ackTest("AG10001", a!.id, null)).toMatchObject({ status: 404 });
    expect(ackTest("AH35246", b!.id, "again")).toMatchObject({ nudge: { status: "acked", remarks: "testing", already_acked: true } });
  });

  it("adds to the list unless told to clear it, and caps what is open", () => {
    seedTest("AH35246", 2);
    seedTest("AH35246", 1);
    expect(testNudges("AH35246")).toHaveLength(3);
    seedTest("AH35246", 1, true);
    expect(testNudges("AH35246")).toHaveLength(1);
    expect(seedTest("AH35246", TEST_MAX_OPEN)).toMatchObject({ status: 400 });
  });

  it("keeps the list bounded however often it is seeded", () => {
    for (let i = 0; i < 30; i++) { const [x] = seedTest("AH35246", 1) as { id: number }[]; ackTest("AH35246", x!.id, null); }
    expect(testNudges("AH35246")).toEqual([]);
    for (let i = 0; i < 49; i++) seedTest(`ZZ${String(i).padStart(5, "0")}`, 1);
    expect(seedTest("YY00000", 1)).toMatchObject({ status: 400 });
    expect(Array.isArray(seedTest("AH35246", 1))).toBe(true);
  });
});
