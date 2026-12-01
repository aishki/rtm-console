import type { EngineState } from "@/lib/engine/escalation";
import type { Instance } from "@/lib/types";
import type { Batch } from "./runtime";

/** Work every stream needs the same answer to, done once per tick (keyed by the batch, so it cannot outlive it). */
interface Shared { changed: Map<number, Instance[]>; incidents?: string }
const shared = new WeakMap<Batch, Shared>();
const sharedOf = (b: Batch): Shared => {
  let s = shared.get(b);
  if (!s) shared.set(b, (s = { changed: new Map() }));
  return s;
};

/**
 * The ledger entries changed after revision `rev`, newest first. An old instance acknowledged now
 * has a new `rev`, so this scans by `rev` rather than stopping at the first old `n`.
 * Streams share one result: after each tick they all hold the same revision.
 */
export function changedSince(S: EngineState, b: Batch, rev: number): Instance[] {
  const s = sharedOf(b);
  let list = s.changed.get(rev);
  if (!list) s.changed.set(rev, (list = S.ledger.filter(r => r.rev > rev)));
  return list;
}

/** The whole incident list as JSON, once per batch: streams compare it with what they last saw. */
export function incidentsPrint(S: EngineState, b: Batch): string {
  const s = sharedOf(b);
  return (s.incidents ??= JSON.stringify(S.incidents));
}
