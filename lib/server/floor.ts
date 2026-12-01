import { isOrgId } from "@/lib/orgs";
import type { FloorChoice, Role } from "@/lib/types";
import { defaultOrg, type OrgRole } from "@/lib/engine/identity";

// Which floor a session looks at: a Genesys org's, or (Admins only) its own private simulator or demo floor.

export type { FloorChoice };

/** Told when someone chooses an org that has no Genesys token: it is not started, so it shows nothing yet. */
export const NOT_CONNECTED_TEXT = "This org is not connected yet.";

export const isFloorChoice = (x: unknown): x is FloorChoice => x === "sim" || x === "demo" || isOrgId(x);

/**
 * The floor a session views. `stored` is its saved choice (null: follow the default); `roles` the orgs the person is
 * on (never empty); `realRole` their own role, never a "View as" one.
 * - sim or demo: kept for an Admin whose private floor still runs; otherwise the default org, and the stored choice
 *   is to be cleared (`reset`).
 * - an org: kept when the person is on it; otherwise the default org, and the stored choice is kept, so it comes back
 *   when they are on that floor again.
 */
export function resolveFloor(
  stored: FloorChoice | null,
  roles: OrgRole[],
  realRole: Role,
  privateExists: (kind: "sim" | "demo") => boolean,
): { floor: FloorChoice; reset: boolean } {
  if (stored === "sim" || stored === "demo") {
    return realRole === "admin" && privateExists(stored) ? { floor: stored, reset: false } : { floor: defaultOrg(roles), reset: true };
  }
  if (stored && roles.some(r => r.org === stored)) return { floor: stored, reset: false };
  return { floor: defaultOrg(roles), reset: false };
}

/**
 * Whether a signed-in person may choose `floor` (POST /api/floor). `me.role` is their own role, never a "View as"
 * one; `orgs` every org they are on (Admins and Senior Leaders: all of them).
 * - an org: only one of theirs;
 * - sim or demo: only for an Admin.
 */
export function chooseFloor(
  session: { me: { role: Role }; orgs: Pick<OrgRole, "org">[] },
  floor: unknown,
): { ok: true; floor: FloorChoice } | { ok: false; status: 400 | 403; error: string } {
  if (!isFloorChoice(floor)) return { ok: false, status: 400, error: "Unknown floor." };
  if (floor === "sim" || floor === "demo") {
    return session.me.role === "admin" ? { ok: true, floor } : { ok: false, status: 403, error: "Your role does not allow this action." };
  }
  return session.orgs.some(o => o.org === floor) ? { ok: true, floor } : { ok: false, status: 403, error: "Not one of your floors." };
}

// On globalThis, so the route bundles share one set of watchers.
const g = globalThis as typeof globalThis & { __rtmSessionFloorWatchers?: Map<string, Set<() => void>> };
const watchers = (g.__rtmSessionFloorWatchers ??= new Map());

/** Told when this session chooses another floor. Returns an unsubscribe function. */
export function onSessionFloorChange(sid: string, fn: () => void): () => void {
  let set = watchers.get(sid);
  if (!set) watchers.set(sid, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0 && watchers.get(sid) === set) watchers.delete(sid);
  };
}

/** This session chose another floor: tell its watchers (its streams), and no one else's. */
export function notifySessionFloor(sid: string): void {
  for (const fn of [...(watchers.get(sid) ?? [])]) fn();
}
