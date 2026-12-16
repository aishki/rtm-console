import { cookies } from "next/headers";
import type { Role, View } from "@/lib/types";
import { ROLE_LABEL } from "@/lib/engine/rules";
import { cgsAuth } from "./auth/cgsauth";
import { accessLists } from "./auth/lists";
import { type Denied, type Me, type Resolved, SESSION_COOKIE, hashSession, looksLikeSession, resolveSession } from "./auth/sessions";
import { dropPrivateFloors, hasPrivateFloor, orgFloors } from "./runtime";
import { forgetSubscriptions } from "./push";
import { store } from "./store";

export type { Denied, Me };

/**
 * Only a developer (a member of cgsone's rtmdevs group, as last read) may use "View as", whatever their real role. Permissions
 * follow the role viewed as, so a developer viewing as an Admin acts as one (the Access screen is for developers too, whatever role they view as).
 */
export const canViewAs = (me: Pick<Me, "domainId">, devs: Set<string> = accessLists().devs): boolean => devs.has(me.domainId);

export const VIEW_COOKIE = "rtm_view";
const COOKIE = { path: "/", sameSite: "lax", httpOnly: true } as const;

export { accessLists };

export const isRole = (x: unknown): x is Role => typeof x === "string" && x in ROLE_LABEL;

/**
 * A signed-in person. `sid` is the session hash, which keeps a replay and a private floor to this session. `floor` is
 * the floor they view; `orgs` every org they are on, with their role there.
 */
export interface Session extends Resolved { sid: string }

/** The request's cookies. A stream keeps the ones it was opened with, to re-check its session later. */
export interface Cookies { get(name: string): { value: string } | undefined; delete(name: string): unknown }

function parseView(raw: string | undefined): View | null {
  if (!raw) return null;
  const [role, who] = raw.split(":");
  return { role: isRole(role) ? role : "admin", who: who ? decodeURIComponent(who) : null };
}

/**
 * The caller: a Session, Denied when signed in but on no org's floor (or none is loaded yet), or null when nobody is signed in
 * (no cookie, an unknown or expired session, or one that CGSAuth has just ended). Only usable in route handlers.
 * `kept`: cookies read earlier, for a check made after the request was answered.
 */
export async function readSession(kept?: Cookies): Promise<Session | Denied | null> {
  const jar: Cookies = kept ?? await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (!looksLikeSession(value)) return null;
  const sid = hashSession(value);
  const now = new Date();
  const db = store();
  // Cookies can only be changed in a route handler or server function; elsewhere the stale cookie just stays.
  const forget = () => { try { jar.delete(SESSION_COOKIE); } catch { /* not allowed here */ } };
  const row = await db.readSessionRow(sid, now);
  if (!row) {
    // An ended session's own simulator and demo floor go with it (the purge sweeps those never seen again).
    dropPrivateFloors(sid);
    forget();
    return null;
  }
  const r = await resolveSession(row, {
    cgs: cgsAuth(),
    sessions: db,
    floors: orgFloors(),
    privateExists: kind => hasPrivateFloor(sid, kind),
    lists: accessLists(),
    viewCookie: parseView(jar.get(VIEW_COOKIE)?.value),
    onEnded: forgetSubscriptions,
  }, now);
  if (!r) {
    dropPrivateFloors(sid);
    forget();
    return null;
  }
  return "denied" in r ? r : { sid, ...r };
}

export async function writeView(view: View): Promise<void> {
  (await cookies()).set(VIEW_COOKIE, `${view.role}:${encodeURIComponent(view.who ?? "")}`, COOKIE);
}
