import { cookies } from "next/headers";
import type { Role, View } from "@/lib/types";
import { ROLE_LABEL } from "@/lib/engine/rules";
import { env, idList } from "@/lib/env";
import { cgsAuth } from "./auth/cgsauth";
import { type Denied, type Me, SESSION_COOKIE, hashSession, looksLikeSession, resolveSession } from "./auth/sessions";
import { liveRuntime, onScreenFloor } from "./runtime";
import { store } from "./store";

export type { Denied, Me };

/** The "View as" selector, for signed-in Admins only. */
export const VIEW_AS = env().NEXT_PUBLIC_VIEW_AS === "1";

const VIEW_COOKIE = "rtm_view";
const COOKIE = { path: "/", sameSite: "lax", httpOnly: true } as const;

export const isRole = (x: unknown): x is Role => typeof x === "string" && x in ROLE_LABEL;

/** A signed-in person. `sid` is the session hash, which keeps a replay private to this session. */
export interface Session { sid: string; me: Me; view: View }

function parseView(raw: string | undefined): View | null {
  if (!raw) return null;
  const [role, who] = raw.split(":");
  return { role: isRole(role) ? role : "admin", who: who ? decodeURIComponent(who) : null };
}

/**
 * The caller: a Session, Denied when signed in but not let onto the floor on screen, or null when nobody is signed in
 * (no cookie, an unknown or expired session, or one that CGSAuth has just ended). Only usable in route handlers.
 */
export async function readSession(): Promise<Session | Denied | null> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (!looksLikeSession(value)) return null;
  const sid = hashSession(value);
  const now = new Date();
  const db = store();
  const row = await db.readSessionRow(sid, now);
  if (!row) return null;
  const r = await resolveSession(row, {
    cgs: cgsAuth(),
    sessions: db,
    // Nothing starts the floor at boot: the first request does, as it did before sign-in (else "starting" never ends).
    floor: onScreenFloor() ?? liveRuntime().engine.S,
    lists: { admins: idList(env().RTM_ADMIN_IDS), seniors: idList(env().RTM_SENIOR_IDS) },
    viewAs: VIEW_AS,
    viewCookie: parseView(jar.get(VIEW_COOKIE)?.value),
  }, now);
  if (!r) {
    // Cookies can only be changed in a route handler or server function; elsewhere the stale cookie just stays.
    try { jar.delete(SESSION_COOKIE); } catch { /* not allowed here */ }
    return null;
  }
  return "denied" in r ? r : { sid, ...r };
}

export async function writeView(view: View): Promise<void> {
  (await cookies()).set(VIEW_COOKIE, `${view.role}:${encodeURIComponent(view.who ?? "")}`, COOKIE);
}
