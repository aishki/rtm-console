import { describe, expect, it } from "vitest";
import { defaultRules } from "@/lib/engine/rules";
import { SAMPLE_N, sampleFor, type SampleContext } from "./sampleAlerts";

const rules = defaultRules();
const ann = { uid: "u-ann", name: "Reyes, Ann - AG12345", team: "Team Alpha", state: "avail" as const };
const off = { uid: "u-bo", name: "Bo Tan", team: "Team Bravo", state: "off" as const };

describe("sampleFor", () => {
  it("an agent gets their own nudge, marked as a sample with no instance", () => {
    const s = sampleFor("agent", { viewerName: "Reyes, Ann - AG12345", agents: [ann], rules });
    expect(s.type).toBe("nudge");
    if (s.type !== "nudge") return;
    expect(s.nudge).toMatchObject({ n: SAMPLE_N, sample: true, agentId: "u-ann", first: "Ann", team: "Team Alpha" });
    expect(s.nudge.body).toMatch(/break has run 15:47/);
  });

  it("a Team Lead gets the strike-2 call-out addressed to them, about someone working in their span", () => {
    const s = sampleFor("tl", { viewerName: "Rina Velasco", agents: [off, ann], rules });
    expect(s).toEqual({
      type: "toast", kind: "warn",
      title: "Sample · Reyes, Ann - AG12345 · Overbreak",
      body: "Aux Break longer than 900s · now 15:47 · strike 2 · to TL Rina Velasco",
    });
  });

  it("a Manager gets the operations escalation that notifies them", () => {
    const s = sampleFor("mgr", { viewerName: "Ava Santiago", agents: [ann], rules });
    expect(s).toMatchObject({ type: "toast", kind: "esc", title: "Sample · Ops escalation · Reyes, Ann - AG12345" });
    expect(s.type === "toast" && s.body).toContain("Mgr Ava Santiago notified");
  });

  it("an Admin and a Senior Leader get critical queue call-outs, using the live thresholds", () => {
    const tuned = rules.map(r => (r.id === "cq" ? { ...r, thr: 20 } : r));
    expect(sampleFor("admin", { viewerName: null, agents: [ann], rules: tuned })).toMatchObject({
      type: "toast", kind: "crit", title: "Sample · Queue · Queue backlog · Critical", body: "Calls in queue above 20calls · now 24 · Team Alpha",
    });
    expect(sampleFor("senior", { viewerName: null, agents: [ann], rules })).toMatchObject({
      type: "toast", kind: "crit", title: "Sample · Queue · Service level · Critical", body: "Interval SL below 80% · now 71% · Team Alpha",
    });
  });

  it("still works with nobody on screen", () => {
    const ctx: SampleContext = { viewerName: null, agents: [], rules };
    expect(sampleFor("tl", ctx)).toMatchObject({ title: "Sample · Sample Agent · Overbreak" });
    const s = sampleFor("agent", { ...ctx, viewerName: "Kim Di" });
    expect(s.type === "nudge" && s.nudge.first).toBe("Kim");
  });
});
