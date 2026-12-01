/**
 * A simulated floor for measuring and testing the streams (made-up names): the benchmark
 * (tools/bench/stream-fanout.ts) and the stream equivalence test build the same one.
 */
import { performance } from "node:perf_hooks";
import { createEngine } from "@/lib/engine/engine";
import { defaultRules } from "@/lib/engine/rules";
import { type Floor, peopleFor } from "@/lib/engine/scope";
import { SimFeed, simulateReplies } from "@/lib/feed/SimFeed";
import type { Role, Team, View } from "@/lib/types";
import type { Batch, Runtime } from "./runtime";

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

export interface SimFloor {
  rt: Runtime;
  /** One engine second, as the runtime's step() does it; returns that second's batch. */
  second(): Batch;
  /** How long playing the first `seconds` of the shift took. */
  warmMs: number;
}

/**
 * `agents` on teams of 16 (four teams to a Manager, six LOBs), with `seconds` of the shift already
 * played so the ledger and incidents are a realistic size. Leaders ack most call-outs, as warm() does.
 * The same `seed` gives the same floor.
 */
export function simFloor(opts: { agents: number; seconds: number; seed: number }): SimFloor {
  const rnd = mulberry32(opts.seed);
  const teams = Math.ceil(opts.agents / TEAM_SIZE);
  const org: Team[] = Array.from({ length: teams }, (_, i) => ({
    team: `Team ${String(i + 1).padStart(3, "0")}`,
    tl: `Lead ${String(i + 1).padStart(3, "0")}`,
    mgr: `Manager ${String(Math.floor(i / TEAMS_PER_MGR) + 1).padStart(3, "0")}`,
    lob: `LOB ${(i % 6) + 1}`,
  }));
  const seats = Array.from({ length: opts.agents }, (_, i) => ({ name: `Agent ${String(i + 1).padStart(4, "0")}`, team: org[Math.floor(i / TEAM_SIZE)].team }));

  let batch: Batch = { toasts: [], nudges: [] };
  const engine = createEngine({ toast: e => batch.toasts.push(e), nudge: e => batch.nudges.push(e) }, { rules: defaultRules(), deriveAdh: true });
  const feed = new SimFeed({ thr: engine.thr, strikes: (uid, id) => engine.S.agents.find(a => a.uid === uid)?.strikes[id] ?? 0 }, rnd, { org, seats, real: false });
  engine.reset({ t: 8 * 3600 });
  feed.subscribe(engine.ingest);
  const S = engine.S;

  function second(): Batch {
    batch = { toasts: [], nudges: [] };
    feed.tick?.(S.t + 1);
    engine.tick();
    simulateReplies(S, engine.comment, rnd);
    return batch;
  }

  const warmStart = performance.now();
  S.quiet = true;
  for (let i = 0; i < opts.seconds; i++) {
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

  const rt = { kind: "live", engine, feed, pendingNudge: () => null } as unknown as Runtime;
  return { rt, second, warmMs };
}

/** Everyone who could hold a stream: every agent (My View), Team Lead and Manager, an Admin and a Senior Leader. */
export function viewsOf(S: Floor): View[] {
  return [
    ...S.agents.map(a => ({ role: "agent" as Role, who: a.uid })),
    ...peopleFor(S, "tl").map(p => ({ role: "tl" as Role, who: p.key })),
    ...peopleFor(S, "mgr").map(p => ({ role: "mgr" as Role, who: p.key })),
    { role: "admin", who: null }, { role: "senior", who: null },
  ];
}
