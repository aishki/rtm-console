import { createHash, randomBytes } from "node:crypto";
import type { Role, View } from "@/lib/types";
import type { Floor } from "@/lib/engine/scope";
import { identify } from "@/lib/engine/identity";
import type { SessionRow, Store } from "@/lib/store/store";
import type { CgsAuth } from "./cgsauth";

export { SESSION_COOKIE, SESSION_MAX_AGE, looksLikeSession } from "./cookie";

/** CGSAuth is asked about a session at most this often. */
export const RECHECK_MS = 5 * 60_000;

export const STARTING_TEXT = "The console is starting. Try again in a minute.";
export const NO_ACCESS_TEXT = "You do not have access to this floor.";

/** The signed-in person. `who` is their uid on the floor on screen; null for an Admin or Senior Leader. */
export interface Me { domainId: string; name: string; role: Role; who: string | null }

/** Signed in, but not let in: the floor is not loaded yet, or they are not on it. */
export type Denied = { denied: "starting" | "no-access" };

/** A new cookie value: 32 random bytes as base64url. */
export const newSessionValue = (): string => randomBytes(32).toString("base64url");

/** What is stored for a cookie value: its SHA-256, as hex. */
export const hashSession = (value: string): string => createHash("sha256").update(value).digest("hex");

const stamp = (d: Date | null): number | null => (d ? d.getTime() : null);

/**
 * Whether a session may go on. CGSAuth is asked at most every RECHECK_MS; when it is not configured or cannot be
 * reached the session is kept (fail open, as cgsone does). It ends when the associate is no longer active and enabled,
 * the credential is gone, or the password changed since sign-in.
 */
export async function recheck(cgs: CgsAuth | null, row: SessionRow, now: Date): Promise<"keep" | "end"> {
  if (now.getTime() - row.checkedAt.getTime() < RECHECK_MS || !cgs) return "keep";
  try {
    const [associate, credential] = await Promise.all([cgs.associate(row.domainId), cgs.credential(row.domainId)]);
    if (!associate || !credential) return "end";
    return stamp(credential.passwordChangedAt) === stamp(row.pwdChangedAt) ? "keep" : "end";
  } catch (e) {
    console.warn(`Session re-check skipped, CGSAuth unreachable: ${e instanceof Error ? e.name : "unknown error"}`);
    return "keep";
  }
}

export interface ResolveDeps {
  cgs: CgsAuth | null;
  sessions: Pick<Store, "sessionChecked" | "deleteSession">;
  /** The floor on screen for the whole server, never a session's replay. */
  floor: Floor | null;
  lists: { admins: Set<string>; seniors: Set<string> };
  /** "View as" is switched on for this server. */
  viewAs: boolean;
  /** The view chosen through "View as", if any. */
  viewCookie: View | null;
  /** Told the push endpoints that went with a session that has just ended. */
  onEnded?: (endpoints: string[]) => void;
}

/**
 * Who a stored session belongs to and what they view, or null when the session has ended (it is then deleted).
 * The role is worked out afresh from the floor; only an Admin may view as someone else.
 */
export async function resolveSession(row: SessionRow, deps: ResolveDeps, now: Date): Promise<{ me: Me; view: View } | Denied | null> {
  if ((await recheck(deps.cgs, row, now)) === "end") {
    const endpoints = await deps.sessions.deleteSession(row.hash);
    deps.onEnded?.(endpoints);
    return null;
  }
  if (now.getTime() - row.checkedAt.getTime() >= RECHECK_MS) await deps.sessions.sessionChecked(row.hash, now);

  const id = identify(deps.floor, row.domainId, deps.lists);
  if (id === "starting") return { denied: "starting" };
  if (!id) return { denied: "no-access" };
  const me: Me = { domainId: row.domainId, name: row.name, role: id.role, who: id.who };
  const view = me.role === "admin" && deps.viewAs && deps.viewCookie ? deps.viewCookie : { role: me.role, who: me.who };
  return { me, view };
}
