import { createHash, randomBytes } from "node:crypto";
import type { Role, View } from "@/lib/types";
import type { OrgId } from "@/lib/orgs";
import type { Floor } from "@/lib/engine/scope";
import { type AccessLists, defaultOrg, identifyAcross, type OrgRole } from "@/lib/engine/identity";
import { type FloorChoice, resolveFloor } from "@/lib/server/floor";
import type { SessionRow, Store } from "@/lib/store/store";
import type { CgsAuth } from "./cgsauth";

export { SESSION_COOKIE, SESSION_MAX_AGE, looksLikeSession } from "./cookie";

/** CGSAuth is asked about a session at most this often. */
export const RECHECK_MS = 5 * 60_000;

export const STARTING_TEXT = "The console is starting. Try again in a minute.";
/** Shown when the floor a session views belongs to an org with no Genesys token. */
export const NOT_CONNECTED_TEXT = "This org is not connected yet.";
export const NO_ACCESS_TEXT = "You do not have access to this floor.";

/**
 * The signed-in person on the floor they are viewing. `org` is that floor's org (null on their own simulator or demo
 * floor); `role` and `who` are theirs on it (`who`: their uid there; null for an Admin or Senior Leader).
 */
export interface Me { domainId: string; name: string; role: Role; who: string | null; org: OrgId | null }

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
  sessions: Pick<Store, "sessionChecked" | "deleteSession" | "setSessionFloor">;
  /** Every connected org's floor (null while it starts), never a session's replay. */
  floors: { org: OrgId; floor: Floor | null }[];
  /** Whether this session's own simulator or demo floor is running. */
  privateExists: (kind: "sim" | "demo") => boolean;
  /** `devs` (rtmdevs) may use "View as", whatever their role. */
  lists: AccessLists & { devs: Set<string> };
  /** The view chosen through "View as", if any. */
  viewCookie: View | null;
  /** Told the push endpoints that went with a session that has just ended. */
  onEnded?: (endpoints: string[]) => void;
}

/** A session let in: who they are on the floor they view, that floor, and every org they are on (with their role there). */
export interface Resolved { me: Me; view: View; floor: FloorChoice; orgs: OrgRole[] }

/**
 * Who a stored session belongs to and what they view, or null when the session has ended (it is then deleted).
 * The orgs and roles are worked out afresh from every org's floor; the role is the one on the floor being viewed.
 * Only a developer (rtmdevs) may view as someone else.
 */
export async function resolveSession(row: SessionRow, deps: ResolveDeps, now: Date): Promise<Resolved | Denied | null> {
  if ((await recheck(deps.cgs, row, now)) === "end") {
    const endpoints = await deps.sessions.deleteSession(row.hash);
    deps.onEnded?.(endpoints);
    return null;
  }
  if (now.getTime() - row.checkedAt.getTime() >= RECHECK_MS) await deps.sessions.sessionChecked(row.hash, now);

  const orgs = identifyAcross(deps.floors, row.domainId, deps.lists);
  if (orgs === "starting") return { denied: "starting" };
  if (!orgs) return { denied: "no-access" };
  // Their own role: the highest one (Admins and Senior Leaders hold the same role on every org).
  const real = orgs.find(o => o.org === defaultOrg(orgs))!;
  const { floor, reset } = resolveFloor(row.floor, orgs, deps.lists.devs.has(row.domainId), deps.privateExists);
  if (reset) {
    try { await deps.sessions.setSessionFloor(row.hash, null); } catch (e) {
      console.warn(`Could not clear a session's floor choice: ${e instanceof Error ? e.name : "unknown error"}`);
    }
  }
  const on = orgs.find(o => o.org === floor);
  const me: Me = on
    ? { domainId: row.domainId, name: row.name, role: on.role, who: on.who, org: on.org }
    : { domainId: row.domainId, name: row.name, role: real.role, who: null, org: null };
  const view = deps.lists.devs.has(row.domainId) && deps.viewCookie ? deps.viewCookie : { role: me.role, who: me.who };
  return { me, view, floor, orgs };
}
