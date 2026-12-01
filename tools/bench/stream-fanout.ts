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
import type { Batch } from "@/lib/server/runtime";
import { type Sent, type Since, newSent, sinceNow, tickMsg } from "@/lib/server/snapshot";
import { simFloor, viewsOf } from "@/lib/server/streamHarness";
import type { Role, View } from "@/lib/types";

const arg = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const AGENTS = arg("agents", 1000), HOURS = arg("hours", 4), ROUNDS = arg("rounds", 60);

// ── The floor, with part of a shift played so the ledger is a realistic size ──────────────────────
const { rt, second, warmMs } = simFloor({ agents: AGENTS, seconds: HOURS * 3600, seed: 42 });
const S = rt.engine.S;
const teams = S.org.length;

// ── Viewers: everyone who could hold a stream (two Admins, no Senior Leader) ───────────────────────
const views: View[] = [...viewsOf(S).filter(v => v.role !== "senior"), { role: "admin", who: null }];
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
