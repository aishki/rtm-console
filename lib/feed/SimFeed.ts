import { rollUp } from "@/lib/queueStats";
import type { AgentState, AgentStateEvent, Instance, OrgPerson, Queue, QueueCounts, RuleId, Team } from "@/lib/types";
import type { FeedHandlers, FeedSource } from "./FeedSource";
import { teamLines } from "./teamLines";

// Stand-in for the Gencloud feed so the console moves without a live floor: organic state
// changes, a drifting queue, a few repeat offenders and one feed outage. It runs on an Admin's
// private simulator floor (in dev and production builds alike), and is what a listed Admin
// chooses locally when no org has a Genesys token.

const FIRST = ["Amara", "Joshua", "Bea", "Miguel", "Katrina", "Paolo", "Lara", "Chris", "Ivy", "Dan", "Mika", "Ryan", "Cess", "Leo", "Trish", "Arvin", "Nina", "Jomar", "Ella", "Marc", "Faye", "Ken", "Rhea", "Toby", "Andrea", "Carlo", "Denise", "Enzo", "Gab", "Hazel", "Iris", "Jun", "Kim", "Liza", "Mae", "Noel", "Pia", "Raf", "Sam", "Tess"];
const LAST = ["Reyes", "Lim", "Santos", "Cruz", "Uy", "Dizon", "Mendoza", "Bautista", "Ramos", "Villanueva", "Torres", "Gomez", "Aquino", "Navarro", "Ocampo", "Salazar", "Castro", "Flores", "Domingo", "Rivera", "Soriano", "Padilla", "Velasco", "Manalo", "Garcia", "Tan", "Lopez", "Chua", "Morales", "Pascual"];
// Production-scale sample: 10 teams of 15–25 agents (199 total), 4 managers, 4 LOBs.
const ORG_DEFAULT: (Team & { size: number })[] = [
  { team: "Team Alpha", tl: "Rina Velasco", mgr: "Ava Santiago", lob: "PAP Intake", size: 22 },
  { team: "Team Bravo", tl: "Marco Tan", mgr: "Ava Santiago", lob: "PAP Intake", size: 18 },
  { team: "Team Charlie", tl: "Dess Aquino", mgr: "Ava Santiago", lob: "PAP Intake", size: 25 },
  { team: "Team Delta", tl: "Jon Rivera", mgr: "Leo Fernandez", lob: "Member Care", size: 16 },
  { team: "Team Echo", tl: "Grace Lim", mgr: "Leo Fernandez", lob: "Member Care", size: 20 },
  { team: "Team Foxtrot", tl: "Paulo Reyes", mgr: "Leo Fernandez", lob: "Member Care", size: 24 },
  { team: "Team Golf", tl: "Mia Cortez", mgr: "Carmela Diaz", lob: "Claims", size: 15 },
  { team: "Team Hotel", tl: "Ben Ocampo", mgr: "Carmela Diaz", lob: "Claims", size: 19 },
  { team: "Team India", tl: "Lea Soriano", mgr: "Ramon Villar", lob: "Provider Services", size: 23 },
  { team: "Team Juliet", tl: "Vic Mercado", mgr: "Ramon Villar", lob: "Provider Services", size: 17 },
];
function makeNames(n: number): string[] {
  const out: string[] = [], used = new Set<string>();
  for (let i = 0; out.length < n; i++) {
    const nm = FIRST[i % FIRST.length] + " " + LAST[(i * 7 + Math.floor(i / FIRST.length) * 3) % LAST.length];
    if (!used.has(nm)) { used.add(nm); out.push(nm); }
  }
  return out;
}

/** A simulated agent's uid. Never a Genesys ID, so simulated records can't be taken for real people's. */
export const simUid = (name: string): string => `sim:${name}`;

/**
 * Who sits on the simulated floor. `real`: the names were borrowed from the Gencloud roster.
 * The demo floor (lib/feed/demoSeed.ts) also gives each seat its uid, the queue membership and the
 * reporting lines; without them, uids come from the names, queues are the teams and lines come from `org`.
 */
export interface SimSeed {
  org: Team[]; seats: { name: string; team: string; uid?: string }[]; real: boolean;
  members?: Record<string, string[]>;
  people?: OrgPerson[];
}

function sampleSeed(): SimSeed {
  const seats = ORG_DEFAULT.flatMap(t => Array.from({ length: t.size }, () => t.team));
  const names = makeNames(seats.length);
  return { org: ORG_DEFAULT.map(({ team, tl, mgr, lob }) => ({ team, tl, mgr, lob })), seats: seats.map((team, i) => ({ name: names[i], team })), real: false };
}

/**
 * A floor of the simulator's usual shape (its ten team slots and their sizes) under real
 * names: the largest teams of the roster and the first agents of each. Where the roster has
 * no lead, manager or LOB for a team, the sample one stays. Null when the roster has nobody.
 */
export function seedFromRoster(roster: { org: Team[]; agents: { name: string; team: string }[] } | null): SimSeed | null {
  if (!roster) return null;
  const byTeam = new Map<string, string[]>(), used = new Set<string>();
  for (const a of roster.agents) {
    // A simulated agent's uid is made from their name, so each name sits once.
    if (used.has(a.name)) continue;
    used.add(a.name);
    byTeam.set(a.team, [...(byTeam.get(a.team) ?? []), a.name]);
  }
  const teams = roster.org.filter(t => byTeam.has(t.team)).sort((a, b) => byTeam.get(b.team)!.length - byTeam.get(a.team)!.length).slice(0, ORG_DEFAULT.length);
  if (!teams.length) return null;
  return {
    org: teams.map((t, i) => ({ team: t.team, tl: t.tl || ORG_DEFAULT[i].tl, mgr: t.mgr || ORG_DEFAULT[i].mgr, lob: t.lob && t.lob !== t.team ? t.lob : ORG_DEFAULT[i].lob })),
    seats: teams.flatMap((t, i) => byTeam.get(t.team)!.slice(0, ORG_DEFAULT[i].size).map(name => ({ name, team: t.team }))),
    real: true,
  };
}

type Rogue = "acw" | "aux" | "break" | "short" | "off" | "hold";
const ROGUE_STATE: Partial<Record<Rogue, AgentState>> = { acw: "acw", aux: "auxp", break: "auxb", off: "off" };
const ROGUE_RULE: Partial<Record<Rogue, RuleId>> = { short: "short", hold: "hold", acw: "acw" };

/** One team's queue: how hot it runs (1 is typical), its share of the floor's calls, and its interval counts. */
interface SimQueue { heat: number; volume: number; counts: QueueCounts }

/** Heats spread evenly over this range, so some queues always run hot and others quiet. */
const HEAT_MIN = 0.4, HEAT_SPAN = 1.2;
/** A hot queue sits this many SL points below the floor, and a quiet one as many above. */
const SL_PER_HEAT = 20;
/** Calls in each team's interval window, at average volume: a half-hour of the floor's traffic. */
const INTERVAL_CALLS = 1500;
/** Chance per second of a backlog spike on the floor, and its size in calls. */
const SPIKE_CHANCE = 0.004, SPIKE_CALLS = 7;

/** `pinned`: held by a demo cue; nothing organic moves the agent until unpinned. */
interface SimAgent { uid: string; name: string; team: string; state: AgentState; stTime: number; onHold: boolean; holdTime: number; rogue: Rogue | null; pinned?: boolean }

/** What the simulator reads back from the engine: live thresholds and strike counts. */
export interface SimProbe {
  thr(id: RuleId): number;
  /** `uid`: the agent's uid. */
  strikes(uid: string, id: RuleId): number;
}

export interface SimOptions {
  /** "demo": the demo floor (lib/feed/demoSeed.ts) rather than the simulator. Default "sim". */
  kind?: "sim" | "demo";
}

export class SimFeed implements FeedSource {
  readonly kind: "sim" | "demo";
  /** Per-tick chance an ordinary call ends early (15-30 s, a short call). The demo floor keeps short calls
   *  rare so its call-outs are not mostly "Short call ×3" and the presenter's cued escalation stands out. */
  private readonly earlyEnd: number;
  private h: FeedHandlers | null = null;
  private agents: SimAgent[] = [];
  /** The floor's numbers: the roll-up of the teams' queues. Agents read its `cq`. */
  private queue: Queue;
  /** The floor's own walk (calls waiting, SL, ASA, abandon %); each team's numbers are skewed from it by heat. */
  private walk = { cq: 3, sl: 92, asa: 18, ab: 2 };
  private queues = new Map<string, SimQueue>();
  private outage = 0;
  /** Engine second at which the feed goes silent for a while. */
  outageAt = -1;
  /** Demo cues waiting for the next tick: the state to put the agent in, and how long they have been in it. */
  private cues = new Map<string, { state: AgentState; elapsed: number }>();

  constructor(private readonly probe: SimProbe, private readonly rnd: () => number = Math.random, readonly seed: SimSeed = sampleSeed(), opts: SimOptions = {}) {
    this.kind = opts.kind ?? "sim";
    this.earlyEnd = this.kind === "demo" ? 0.0002 : 0.0018;
    // One simulated queue per real queue when the seed has the membership, otherwise one per team.
    const teams = seed.members ? Object.keys(seed.members) : seed.org.map(t => t.team), n = teams.length;
    // One slot per team across the heat range, dealt out in random order.
    const slots = teams.map((_, i) => HEAT_MIN + HEAT_SPAN * ((i + rnd()) / n));
    const heats = teams.map(() => slots.splice(Math.floor(rnd() * slots.length), 1)[0]);
    const weight = heats.map(h => 0.6 + 0.4 * h), total = weight.reduce((a, b) => a + b, 0);
    teams.forEach((team, i) => this.queues.set(team, { heat: heats[i], volume: weight[i] / total, counts: { waiting: 0, offered: 0, answered: 0, abandoned: 0, answerSec: 0, slWithin: 0, slCounted: 0 } }));
    this.refreshCounts();
    this.queue = this.floor();
  }

  /**
   * Writes each team's counts from the floor walk, skewed by heat: hot queues hold more of the backlog,
   * answer slower, abandon more and miss service level, while the call-weighted floor lands back on the walk.
   */
  private refreshCounts() {
    const w = this.walk, qs = [...this.queues.values()];
    const hbar = qs.reduce((a, q) => a + q.volume * q.heat, 0), hsum = qs.reduce((a, q) => a + q.heat, 0);
    for (const q of qs) {
      const c = q.counts, rel = q.heat / hbar;
      const sl = Math.max(0, Math.min(100, w.sl - SL_PER_HEAT * (q.heat - hbar)));
      const ab = Math.min(100, w.ab * rel);
      c.waiting = Math.round(w.cq * (q.heat / hsum) * 10) / 10;
      c.offered = Math.round(INTERVAL_CALLS * q.volume);
      c.abandoned = Math.round(c.offered * ab / 100);
      c.answered = c.offered - c.abandoned;
      c.answerSec = Math.round(c.answered * w.asa * rel);
      c.slCounted = c.offered;
      c.slWithin = Math.round(c.offered * sl / 100);
    }
  }

  private floor(): Queue { return rollUp([...this.queues.values()].map(q => q.counts))!; }

  subscribe(handlers: FeedHandlers): () => void {
    this.h = handlers;
    const { org, seats } = this.seed;
    // Seat names are unique (seedFromRoster skips repeats), so they make the made-up uids.
    const roster = seats.map(({ name, team, uid }, i) => ({
      uid: uid ?? simUid(name), name, team,
      state: (i % 12 === 11 ? "off" : this.rnd() < 0.55 ? "oncall" : "avail") as AgentState,
      stTime: Math.floor(this.rnd() * 200), aht: 380 + Math.floor(this.rnd() * 160),
      calls: Math.floor(this.rnd() * 8), adh: 93 + Math.floor(this.rnd() * 7),
    }));
    this.agents = roster.map(a => ({ uid: a.uid, name: a.name, team: a.team, state: a.state, stTime: a.stTime, onHold: false, holdTime: 0, rogue: null }));
    // Each team's agents report to its Team Lead, and the Team Lead to the team's Manager.
    handlers.onRoster({ org, agents: roster, people: this.seed.people ?? teamLines(org, roster, "sim:"), ...(this.seed.members && { members: this.seed.members }) });
    return () => { this.h = null; };
  }

  tick(t: number): void {
    if (!this.h) return;
    if (this.outage === 0 && t === this.outageAt) this.outage = 44;
    if (this.outage > 0) { this.outage--; return; } // silent: no events, no heartbeat
    for (const [uid, c] of this.cues) {
      const a = this.agents.find(x => x.uid === uid);
      if (!a) continue;
      a.state = c.state; a.stTime = c.elapsed; a.onHold = false; a.holdTime = 0;
      this.emit({ uid, state: c.state, elapsed: c.elapsed });
    }
    this.cues.clear();
    for (const a of this.agents) this.tickAgent(a);
    this.tickQueue();
    this.maybeRogue(t);
    this.h.onQueue({ ...this.queue }, Object.fromEntries([...this.queues].map(([team, q]) => [team, { ...q.counts }])));
    this.h.onHeartbeat();
  }

  private emit(e: AgentStateEvent) { this.h?.onAgentState(e); }
  private toState(a: SimAgent, s: AgentState, callEnded?: AgentStateEvent["callEnded"]) {
    if (a.state === s && !callEnded) return;
    if (a.state === "oncall" && s !== "oncall") { a.onHold = false; a.holdTime = 0; }
    a.state = s; a.stTime = 0;
    this.emit({ uid: a.uid, state: s, callEnded });
  }
  private setHold(a: SimAgent, on: boolean) {
    a.onHold = on; a.holdTime = 0;
    this.emit({ uid: a.uid, state: a.state, onHold: on });
  }
  private endCall(a: SimAgent) { this.toState(a, "acw", { transferred: this.rnd() < 0.1 }); }

  /**
   * Demo cue: hold the agent and put them in `state` as of `elapsed` seconds ago, on the next tick.
   * An agent already in `state` goes Available first, so a rule they breach fires again.
   */
  cue(uid: string, state: AgentState, elapsed: number): void {
    const a = this.agents.find(x => x.uid === uid);
    if (!a) return;
    a.pinned = true; a.rogue = null;
    if (a.state === state) this.toState(a, "avail");
    this.cues.set(uid, { state, elapsed });
  }

  /** Let a cued agent move on their own again. */
  unpin(uid: string): void {
    const a = this.agents.find(x => x.uid === uid);
    if (a) a.pinned = false;
  }

  private tickAgent(a: SimAgent) {
    const thr = this.probe.thr;
    a.stTime++;
    if (a.pinned) return;
    const r = this.rnd();
    switch (a.state) {
      case "avail": if (r < (this.queue.cq > 6 ? 0.2 : 0.06)) this.toState(a, "oncall"); break;
      case "oncall":
        if (a.onHold) {
          a.holdTime++;
          const done = a.rogue === "hold" ? (a.holdTime > thr("hold") * 1.6 && r < 0.05) : (a.holdTime > 25 && r < 0.08);
          if (done) this.setHold(a, false);
        } else if (r < (a.rogue === "hold" ? 0.012 : 0.0015)) this.setHold(a, true);
        if (a.rogue === "short") { if (a.stTime > 8 && r < 0.14) this.endCall(a); }
        else if (a.stTime > 120 && r < 0.012 && !a.onHold) this.endCall(a);
        else if (!a.rogue && a.stTime > 15 && r < this.earlyEnd) this.endCall(a);
        break;
      case "outb": if (a.stTime > 120 && r < 0.02) this.endCall(a); break;
      case "acw":
        if (a.rogue === "acw") { if (a.stTime > thr("acw") * 1.8 && r < 0.05) this.toState(a, "avail"); }
        else if (a.stTime > 25 && r < 0.09) this.toState(a, "avail");
        break;
      case "auxb":
        if (a.rogue === "break") { if (a.stTime > thr("ovbrk") * 1.5 && r < 0.04) { this.toState(a, "avail"); a.rogue = null; } }
        else if (a.stTime > 300 && r < 0.05) this.toState(a, "avail");
        break;
      case "auxp":
        if (a.rogue === "aux") { if (a.stTime > thr("auxp") * 1.7 && r < 0.04) { this.toState(a, "avail"); a.rogue = null; } }
        else if (a.stTime > 140 && r < 0.06) this.toState(a, "avail");
        break;
      case "off":
        if (a.rogue === "off") { if (a.stTime > thr("offl") * 1.6 && r < 0.03) { this.toState(a, "avail"); a.rogue = null; } }
        else if (r < 0.004) this.toState(a, "avail");
        break;
    }
    if (a.state !== "off") {
      if (r > 0.9988) this.toState(a, "auxb");
      if (a.state === "avail" && !a.rogue && r > 0.9979) this.toState(a, "auxp");
      if (a.state === "avail" && !a.rogue && r > 0.99965) this.toState(a, "off");
      if (a.state === "avail" && !a.rogue && this.rnd() < 0.0009) this.toState(a, "outb");
    }
    if (a.rogue && a.state === "avail" && r < 0.05) {
      if (a.rogue === "hold") { this.toState(a, "oncall"); this.setHold(a, true); }
      else if (a.rogue !== "short") this.toState(a, ROGUE_STATE[a.rogue]!);
    }
    // short/hold/acw rogues have no natural exit; retire them after a few strikes
    const rr = a.rogue ? ROGUE_RULE[a.rogue] : undefined;
    if (rr && this.probe.strikes(a.uid, rr) >= 4) a.rogue = null;
  }

  private tickQueue() {
    const q = this.walk, rnd = this.rnd;
    q.cq = Math.max(0, Math.round((q.cq + (rnd() - 0.5) * 1.4 - (q.cq > 5 ? 0.35 : 0)) * 10) / 10);
    if (rnd() < SPIKE_CHANCE) q.cq += SPIKE_CALLS;
    q.sl = Math.max(45, Math.min(99, q.sl + (q.cq > this.probe.thr("cq") ? -0.5 : 0.25) * (rnd() + 0.4)));
    q.asa = Math.max(5, Math.round(q.asa + (q.cq > 5 ? 1.4 : -0.8) * rnd()));
    q.ab = Math.max(0, Math.min(25, q.ab + (q.cq > 6 ? 0.3 : -0.18) * (rnd() + 0.3)));
    this.refreshCounts();
    this.queue = this.floor();
  }

  /** Organic repeat behaviour so the escalation ladder shows up without any demo controls. */
  private maybeRogue(t: number) {
    if (t % 60 !== 0) return;
    const c = this.agents.filter(a => !a.rogue && !a.pinned && a.state !== "off");
    if (!c.length || this.agents.filter(a => a.rogue).length >= 4) return;
    const a = c[Math.floor(this.rnd() * c.length)];
    const kind = (["acw", "aux", "break", "short", "off", "hold"] as Rogue[])[Math.floor(this.rnd() * 6)];
    a.rogue = kind;
    if (kind === "short") this.toState(a, "oncall");
    else if (kind === "hold") { this.toState(a, "oncall"); this.setHold(a, true); }
    else this.toState(a, ROGUE_STATE[kind]!);
  }
}

/** Reasons simulated agents send back with a nudge, by rule. Invented, like the rest of the simulation. */
const REPLIES: Partial<Record<RuleId, string[]>> = {
  acw: ["Finishing notes on a complex claim, back in a minute.", "System was slow saving the case, done now.", "Had to document an escalation before closing the case."],
  auxp: ["Stepped away for a restroom break, back now.", "Had to take an urgent personal call, sorry.", "Refilling water, heading back to the queue."],
  ovbrk: ["Lost track of time on break, back on now.", "Long queue at the pantry, apologies.", "Break started late because my last call ran over."],
  short: ["Caller hung up as soon as I greeted them.", "Line dropped, no audio from the member.", "Wrong number, the member ended the call."],
  adh: ["My last call ran past my scheduled break.", "Logged in late because of a system issue this morning.", "Coaching session with my TL ran over."],
  hold: ["Waiting on the provider line to pick up.", "Checking the claim with a senior, member agreed to hold.", "The tool froze while I was pulling up the account."],
  outb: ["Callback to a provider, they kept me on hold.", "Member needed a walkthrough of the whole claim.", "Following up on an escalated case."],
  xfer: ["Mostly misrouted calls for another department today.", "Members asking for pharmacy, which I can't handle.", "Several callers needed a Spanish-speaking agent."],
};
/** A reply comes between these many seconds after the nudge. */
const REPLY_FROM = 15, REPLY_UNTIL = 90;
/** Chance per second inside that window: about a third of nudges get a reason. */
const REPLY_CHANCE = 0.0055;

/**
 * Simulator only: now and then an agent answers a recent nudge with a reason, which also acknowledges it,
 * so the ledger, the trigger feed and the exports have agent comments to show. `ledger` is newest first.
 */
export function simulateReplies(S: { t: number; ledger: Instance[] }, comment: (n: number, text: string, ack: boolean) => unknown, rnd: () => number = Math.random): void {
  for (const r of S.ledger) {
    const age = S.t - r.t;
    if (age > REPLY_UNTIL) break;
    const lines = REPLIES[r.ruleId];
    if (age < REPLY_FROM || r.isFloor || r.stage !== "nudge" || r.cmt !== null || !lines || rnd() >= REPLY_CHANCE) continue;
    comment(r.n, lines[Math.floor(rnd() * lines.length)], true);
  }
}
