import { createDb } from "@/lib/db/client";
import { type Env, env } from "@/lib/env";
import type { QueueMapRow } from "@/lib/import/queueMap";
import type { OrgId } from "@/lib/orgs";
import { memoryStore } from "@/lib/store/memory";
import { postgresStore } from "@/lib/store/postgres";
import type { BootData, RosterNames, SavedSubscription, Store } from "@/lib/store/store";
import type { Rule } from "@/lib/types";
import type { IncidentSeq } from "@/lib/engine/escalation";
import type { SavedFloor } from "@/lib/engine/record";

// The process's store, opened once at start-up (instrumentation.ts), before any request.
// Kept on globalThis so route handlers and the runtime share it, as they share the registry.

const g = globalThis as typeof globalThis & { __rtmStore?: Store; __rtmBoot?: BootData; __rtmPurge?: ReturnType<typeof setInterval> };

export function openStore(e: Env): Store {
  return e.PERSISTENCE_MODE === "postgres" ? postgresStore(createDb(e)) : memoryStore();
}

/**
 * Check the settings, open the store and load what it keeps. Throws when anything is wrong: the
 * server must not take requests without knowing its current rules.
 */
export async function boot(): Promise<void> {
  const s = (g.__rtmStore ??= openStore(env()));
  const rules = await s.loadRules();
  g.__rtmBoot = { rules, ...(await s.loadBoot()) };
}

const PURGE_MS = 5 * 60_000;

/**
 * Delete ended sessions, and the push subscriptions left without one, now and every five minutes after; `onEnded` is
 * told the endpoints removed, then `afterPurge` runs (it stops the private floors of ended sessions). Once per
 * process, started after boot() (instrumentation-node.ts, which passes push's forgetSubscriptions and the runtime's
 * sweep: taking them as arguments keeps this file from importing push.ts and runtime.ts, which import it). A failure
 * is logged and tried again at the next run.
 */
export function scheduleSessionPurge(onEnded: (endpoints: string[]) => void, afterPurge: (now: Date) => Promise<void> = async () => {}): void {
  if (g.__rtmPurge) return;
  const s = store();
  const purge = () => {
    const now = new Date();
    s.purgeSessions(now).then(onEnded).then(() => afterPurge(now)).catch((e: unknown) => {
      console.error(`Session purge failed: ${e instanceof Error ? e.message : "unknown error"}`);
    });
  };
  purge();
  g.__rtmPurge = setInterval(purge, PURGE_MS);
  g.__rtmPurge.unref();
}

/** The store opened at start-up. Outside a server (unit tests) it is the memory store, where that is allowed. */
export function store(): Store {
  if (g.__rtmStore) return g.__rtmStore;
  if (env().PERSISTENCE_MODE === "postgres") throw new Error("The store was not opened at start-up (instrumentation.ts).");
  return (g.__rtmStore = memoryStore());
}

// What the store loaded at start-up. Each is undefined before then (outside a server, unit tests).

export const bootRules = (): Rule[] | undefined => g.__rtmBoot?.rules;
export const bootQueueMap = (): QueueMapRow[] | undefined => g.__rtmBoot?.queueMap;
/** Undefined when the store left it to be read on first use (the memory store). */
export const bootRoster = (org: OrgId): RosterNames | null | undefined => g.__rtmBoot?.rosters[org];
export const bootSubscriptions = (): SavedSubscription[] => g.__rtmBoot?.subscriptions ?? [];
/** The highest call-out number saved; 0 without a database. */
export const bootLastInstance = (): number => g.__rtmBoot?.lastInstance ?? 0;
export const bootIncidentSeq = (): IncidentSeq | null => g.__rtmBoot?.incidentSeq ?? null;
/** An org's saved floor, handed over once: the floor that starts from it then keeps its own. */
export function takeBootFloor(org: OrgId): SavedFloor | undefined {
  const floors = g.__rtmBoot?.floors;
  const f = floors?.[org];
  if (floors) delete floors[org];
  return f;
}
