import type { Agent, NudgeEvent, Role, Rule, ToastKind } from "@/lib/types";
import { firstName } from "@/lib/engine/escalation";
import { fmt } from "@/lib/engine/format";
import { nudgeCopy, ruleOf } from "@/lib/engine/rules";

// Key 1 for developers: a sample of the pop-up the role being viewed gets, so each step of a walk-through shows what that
// person would see. Built in the browser only: nothing is logged, counted or sent, so it is safe on a live floor.

/** The `n` a sample nudge carries: no instance has it, so acknowledging or clearing it touches nothing. */
export const SAMPLE_N = -1;
/** How far past its limit the sample break, call or queue is. */
const OVER = 47;
const SAMPLE = "Sample · ";

export type SampleNudge = NudgeEvent & { sample: true };
export type Sample =
  | { type: "nudge"; nudge: SampleNudge }
  | { type: "toast"; kind: ToastKind; title: string; body: string };

export interface SampleContext {
  /** The person viewed as (the agent's own name in an agent's view; the leader's name otherwise), when known. */
  viewerName: string | null;
  /** The agents on screen: the agent themselves, or the leader's span. */
  agents: Pick<Agent, "uid" | "name" | "team" | "state">[];
  rules: Rule[];
}

/** The agent the sample is about: the agent on screen, else the first one working in the span. */
function subject(role: Role, ctx: SampleContext): { uid: string; name: string; team: string } {
  const a = (role === "agent" ? ctx.agents[0] : ctx.agents.find(x => x.state !== "off") ?? ctx.agents[0]);
  return a ?? { uid: "sample", name: role === "agent" && ctx.viewerName ? ctx.viewerName : "Sample Agent", team: "Sample Team" };
}

/**
 * The pop-up each role gets, as the engine words it (escalation.ts `fire`), marked as a sample:
 * - Agent: their private nudge (Overbreak, strike 1).
 * - Team Lead: the call-out to the TL (Overbreak, strike 2).
 * - Manager: the operations escalation that opens an incident and notifies the manager (strike 3).
 * - Admin (WFM): a critical queue call-out (Queue backlog).
 * - Senior Leader: a critical service-level call-out.
 */
export function sampleFor(role: Role, ctx: SampleContext): Sample {
  const who = subject(role, ctx);
  const leader = ctx.viewerName ?? "you";
  const ovbrk = ruleOf(ctx.rules, "ovbrk");
  const breakFor = ovbrk.thr + OVER;
  const cond = (r: Rule) => `${r.cond} ${r.thr}${r.unit}`;
  switch (role) {
    case "agent":
      return {
        type: "nudge",
        nudge: {
          n: SAMPLE_N, agentId: who.uid, agent: who.name, team: who.team, first: firstName(who.name), sample: true,
          body: nudgeCopy(ovbrk, { state: "auxb", stTime: breakFor } as Agent, ctx.rules),
        },
      };
    case "tl":
      return { type: "toast", kind: "warn", title: `${SAMPLE}${who.name} · ${ovbrk.name}`, body: `${cond(ovbrk)} · now ${fmt(breakFor)} · strike 2 · to TL ${leader}` };
    case "mgr":
      return { type: "toast", kind: "esc", title: `${SAMPLE}Ops escalation · ${who.name}`, body: `${ovbrk.name}: strike 3. INC-SAMPLE opened · Mgr ${leader} notified.` };
    case "admin": {
      const cq = ruleOf(ctx.rules, "cq");
      return { type: "toast", kind: "crit", title: `${SAMPLE}Queue · ${cq.name} · Critical`, body: `${cond(cq)} · now ${cq.thr + 4} · ${who.team}` };
    }
    case "senior": {
      const sl = ruleOf(ctx.rules, "sl");
      return { type: "toast", kind: "crit", title: `${SAMPLE}Queue · ${sl.name} · Critical`, body: `${cond(sl)} · now ${Math.max(0, sl.thr - 9)}% · ${who.team}` };
    }
  }
}
