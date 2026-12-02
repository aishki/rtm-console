/**
 * How long one second of stream work takes when every signed-in associate holds a console open.
 *
 * Every open /api/stream runs tickMsg() once per engine second (app/api/stream/route.ts). This builds a
 * simulated floor (made-up names), plays part of a shift so the ledger and incidents fill up, then times
 * whole "rounds": one tickMsg() plus JSON encoding for every viewer, as the stream route does. One viewer
 * per agent (My View), one per Team Lead, one per Manager, and two Admins.
 *
 *   npm run bench:stream                       (1,000 agents, 4 hours of shift, 60 rounds)
 *   npm run bench:stream -- --agents 2000 --hours 8 --rounds 120
 *
 * Read the result against the 1,000 ms tick: a round near or above it means consoles fall behind and
 * every other request waits, since all of this runs on Node's one thread. No database or network is used.
 */
import "./env";
import { performance } from "node:perf_hooks";
import { createEngine } from "@/lib/engine/engine";
import { defaultRules } from "@/lib/engine/rules";
import { peopleFor } from "@/lib/engine/scope";
import { SimFeed, simulateReplies } from "@/lib/feed/SimFeed";
import type { Batch, Runtime } from "@/lib/server/runtime";
import { type Sent, type Since, newSent, sinceNow, tickMsg } from "@/lib/server/snapshot";
import type { Role, Team, View } from "@/lib/types";

const arg = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const AGENTS = arg("agents", 1000), HOURS = arg("hours", 4), ROUNDS = arg("rounds", 60);
const TEAM_SIZE = 16, TEAMS_PER_MGR = 4;

/** A repeatable random source, so runs compare like with like. */
function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(42);

// ── The floor ────────────────────────────────────────────────────────────────────────────────────
const teams = Math.ceil(AGENTS / TEAM_SIZE);
const org: Team[] = Array.from({ length: teams }, (_, i) => ({
  team: `Team ${String(i + 1).padStart(3, "0")}`,
  tl: `Lead ${String(i + 1).padStart(3, "0")}`,
  mgr: `Manager ${String(Math.floor(i / TEAMS_PER_MGR) + 1).padStart(3, "0")}`,
  lob: `LOB ${(i % 6) + 1}`,
}));
const seats = Array.from({ length: AGENTS }, (_, i) => ({ name: `Agent ${String(i + 1).padStart(4, "0")}`, team: org[Math.floor(i / TEAM_SIZE)].team }));

let batch: Batch = { toasts: [], nudges: [] };
const engine = createEngine({ toast: e => batch.toasts.push(e), nudge: e => batch.nudges.push(e) }, { rules: defaultRules(), deriveAdh: true });
const feed = new SimFeed({ thr: engine.thr, strikes: (uid, id) => engine.S.agents.find(a => a.uid === uid)?.strikes[id] ?? 0 }, rnd, { org, seats, real: false });
engine.reset({ t: 8 * 3600 });
feed.subscribe(engine.ingest);
const S = engine.S;

/** One engine second, as the runtime's step() does it; returns that second's batch. */
function second(): Batch {
  batch = { toasts: [], nudges: [] };
  feed.tick?.(S.t + 1);
  engine.tick();
  simulateReplies(S, engine.comment, rnd);
  return batch;
}

// ── Play part of a shift so the ledger is a realistic size (leaders ack most call-outs, as warm() does) ──
const warmStart = performance.now();
S.quiet = true;
for (let i = 0; i < HOURS * 3600; i++) {
  const seen = S.seq;
  second();
  for (const r of S.ledger) {
    if (r.n <= seen) break;
    if (rnd() < 0.6) { r.status = "acked"; r.ackT = r.t + 8 + Math.floor(rnd() * 70); }
  }
}
S.quiet = false;
engine.rearm();
const warmMs = performance.now() - warmStart;

// ── Viewers: everyone who could hold a stream ──────────────────────────────────────────────────────
const rt = { kind: "live", engine, feed, pendingNudge: () => null } as unknown as Runtime;
const views: View[] = [
  ...S.agents.map(a => ({ role: "agent" as Role, who: a.uid })),
  ...peopleFor(S, "tl").map(p => ({ role: "tl" as Role, who: p.key })),
  ...peopleFor(S, "mgr").map(p => ({ role: "mgr" as Role, who: p.key })),
  { role: "admin", who: null }, { role: "admin", who: null },
];
interface Conn { view: View; sent: Sent; since: Since }

/** One stream's work for one tick: build the scoped message and encode it, as the route does before sending. */
function streamWork(c: Conn | null, view: View, b: Batch): number {
  const msg = tickMsg(rt, view, c ? c.since : null, b, c?.sent);
  const bytes = `data: ${JSON.stringify(msg)}\n\n`.length;
  if (c) c.since = sinceNow(rt);
  return bytes;
}

// First snapshot per connection (what each reconnect costs), timed per role.
const byRole = new Map<Role, number[]>();
const conns: Conn[] = views.map(view => {
  const c: Conn = { view, sent: newSent(), since: sinceNow(rt) };
  const t0 = performance.now();
  const msg = tickMsg(rt, view, null, { toasts: [], nudges: [] }, c.sent);
  JSON.stringify(msg);
  (byRole.get(view.role) ?? byRole.set(view.role, []).get(view.role)!).push(performance.now() - t0);
  c.since = sinceNow(rt);
  return c;
});

// ── Timed rounds: one engine second, then every connection's tick ─────────────────────────────────
const rounds: number[] = [], tickByRole = new Map<Role, number[]>();
let bytes = 0;
for (let r = 0; r < ROUNDS; r++) {
  const b = second();
  const t0 = performance.now();
  for (const c of conns) {
    const s0 = performance.now();
    bytes += streamWork(c, c.view, b);
    (tickByRole.get(c.view.role) ?? tickByRole.set(c.view.role, []).get(c.view.role)!).push(performance.now() - s0);
  }
  rounds.push(performance.now() - t0);
}

// ── Report ───────────────────────────────────────────────────────────────────────────────────────
const pct = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const ms = (x: number): string => `${x.toFixed(1)} ms`;
const us = (x: number): string => `${(x * 1000).toFixed(0)} µs`;
const count = (role: Role) => views.filter(v => v.role === role).length;

console.log(`\nStream fan-out benchmark (node ${process.version})`);
console.log(`Floor: ${S.agents.length} agents, ${teams} teams, ${count("tl")} Team Leads, ${count("mgr")} Managers`);
console.log(`Shift played: ${HOURS} h in ${ms(warmMs)} → ledger ${S.ledger.length} call-outs, ${S.incidents.length} incidents`);
console.log(`Streams: ${conns.length} (${count("agent")} agent, ${count("tl")} TL, ${count("mgr")} Manager, ${count("admin")} Admin)\n`);
console.log(`One round = every stream's work for one engine second (budget: 1,000 ms, shared with all other requests)`);
console.log(`  p50 ${ms(pct(rounds, 0.5))}   p95 ${ms(pct(rounds, 0.95))}   max ${ms(Math.max(...rounds))}   over ${ROUNDS} rounds`);
console.log(`  bytes sent per second: ${(bytes / ROUNDS / 1024).toFixed(0)} KB\n`);
console.log(`Per stream, per tick (average):`);
for (const role of ["agent", "tl", "mgr", "admin"] as Role[]) if (tickByRole.has(role)) console.log(`  ${role.padEnd(6)} ${us(avg(tickByRole.get(role)!))}`);
console.log(`\nFirst snapshot per connection (each reconnect), average / max:`);
for (const role of ["agent", "tl", "mgr", "admin"] as Role[]) if (byRole.has(role)) console.log(`  ${role.padEnd(6)} ${us(avg(byRole.get(role)!))} / ${us(Math.max(...byRole.get(role)!))}`);
const allInit = [...byRole.values()].flat();
console.log(`  all ${conns.length} at once (a floor switch): ${ms(allInit.reduce((a, b) => a + b, 0))}`);
// What one tick message is made of, per role: the fields that cost the most bytes.
console.log(`\nBytes per tick message, by role (average; largest fields):`);
const sample = second();
for (const role of ["agent", "tl", "mgr", "admin"] as Role[]) {
  const mine = conns.filter(c => c.view.role === role);
  if (!mine.length) continue;
  const fields = new Map<string, number>();
  let total = 0;
  for (const c of mine) {
    const msg = tickMsg(rt, c.view, c.since, sample, c.sent) as unknown as Record<string, unknown>;
    c.since = sinceNow(rt);
    total += JSON.stringify(msg).length;
    for (const [k, v] of Object.entries(msg)) if (v !== undefined) fields.set(k, (fields.get(k) ?? 0) + JSON.stringify(v).length);
  }
  const top = [...fields].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k} ${(n / mine.length).toFixed(0)}`).join(", ");
  console.log(`  ${role.padEnd(6)} ${(total / mine.length).toFixed(0)} B  (${top})`);
}
console.log(`\nHeap used: ${(process.memoryUsage().heapUsed / 1024 / 1024).toFixed(0)} MB\n`);
