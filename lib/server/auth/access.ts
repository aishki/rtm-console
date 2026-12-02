import { AccessApplyError, AccessLogError, GROUP, cgsOne, type AccessRole, type CgsOne } from "./cgsone";
import type { CgsAuth } from "./cgsauth";
import { normalizeDomainId } from "./domainId";
import { fallbackAdmins } from "./lists";
import { UNAVAILABLE_TEXT } from "./login";
import type { Me } from "./sessions";

// The Admins and Senior Leaders as last read from CGSONE, kept in memory so every sign-in and request stays synchronous.
// On globalThis: instrumentation (boot) and route bundles load separate copies of this module.
interface AccessState {
  admins: Set<string>;
  seniors: Set<string>;
  loadedAt: Date | null;
  timer?: ReturnType<typeof setInterval>;
  /** True while the last successful read had both groups empty (so the warning is logged on change only). */
  empty?: boolean;
}
const g = globalThis as unknown as { __accessCopy?: AccessState };
const state = (): AccessState => (g.__accessCopy ??= { admins: new Set(), seniors: new Set(), loadedAt: null });

export const REFRESH_MS = 60_000;
export const FIRST_READ_MS = 5_000;

export const accessCopy = (): { admins: Set<string>; seniors: Set<string>; loadedAt: Date | null } => {
  const s = state();
  return { admins: s.admins, seniors: s.seniors, loadedAt: s.loadedAt };
};

/** Reads both groups (from `given`, else this process's CGSONE). On success replaces the copy and returns true; on failure logs, keeps the last good copy and returns false. */
export async function refreshAccess(given?: CgsOne | null): Promise<boolean> {
  try {
    // Inside the try: opening the client can throw too, and that must keep the last good copy as well.
    const cgs = given === undefined ? cgsOne() : given;
    if (!cgs) return false;
    const { admins, seniors } = await cgs.members();
    const s = state();
    s.admins = new Set(admins);
    s.seniors = new Set(seniors);
    s.loadedAt = new Date();
    const empty = admins.length === 0 && seniors.length === 0;
    if (empty && !s.empty) {
      console.warn("CGSONE access read succeeded but groups rtmadmins and rtmseniors are both empty; check the group names and collection if this is not a first deploy");
    }
    s.empty = empty;
    return true;
  } catch (e) {
    console.error("Reading the access groups from CGSONE failed; keeping the last good copy:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** Awaits the first read (at most 5 s), then refreshes every minute. Safe to call twice. */
export async function startAccessRefresh(): Promise<void> {
  const s = state();
  if (s.timer) return;
  s.timer = setInterval(() => void refreshAccess(), REFRESH_MS);
  s.timer.unref?.();
  let wait: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>(resolve => { wait = setTimeout(resolve, FIRST_READ_MS); });
  try {
    await Promise.race([refreshAccess(), limit]);
  } finally {
    clearTimeout(wait);
  }
}

// ---- Changing access, and what the Access screen shows. The route in app/api/access stays thin; everything it answers is decided here.

export const SETTINGS_TEXT = "Access is managed in server settings until CGS One is connected.";
export const LOG_FAILED_TEXT = "We could not record this access change, so it was not applied. Please try again.";
export const NOT_ASSOCIATE_TEXT = "Associate not found";
export const LAST_ADMIN_TEXT = "There must always be at least one Admin.";
export const ROLE_DENIED_TEXT = "Your role does not allow this action.";
const INVALID_ID_TEXT = "Enter a Domain ID: two letters and five digits.";
const INVALID_ROLE_TEXT = "Choose Admin or Senior Leader.";
const FALLBACK_TEXT = "This Admin is set in server settings and cannot be removed here.";
const LABEL: Record<AccessRole, string> = { admin: "an Admin", senior: "a Senior Leader" };
const alreadyText = (role: AccessRole) => `This person is already ${LABEL[role]}.`;
const notMemberText = (role: AccessRole) => `This person is not ${LABEL[role]}.`;

export const HISTORY_ROWS = 100;

export interface AccessDeps { cgs: CgsOne | null; cgsAuth: CgsAuth | null }
export interface Person { domainId: string; name: string | null; source: "cgsone" | "settings" }
export interface HistoryRow {
  action: "grant" | "revoke";
  role: AccessRole;
  targetDomainId: string;
  targetName: string | null;
  approvedBy: string;
  approvedByName: string | null;
  /** ISO 8601. */
  approvedAt: string;
}
export interface AccessView { admins: Person[]; seniors: Person[]; history: HistoryRow[]; managedIn: "cgsone" | "settings" }

type Refusal = { status: 400 | 403 | 404 | 409 | 500 | 503; error: string };

export const isAccessRole = (x: unknown): x is AccessRole => typeof x === "string" && Object.hasOwn(GROUP, x);

const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : "unknown error");

/** Names for Domain IDs from CGSAuth: each unique ID looked up once, null when not an active associate or the lookup fails. */
async function namesFor(ids: Iterable<string>, auth: CgsAuth | null): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)];
  const names = new Map<string, string | null>(unique.map(id => [id, null]));
  if (!auth) return names;
  await Promise.all(unique.map(async id => {
    try {
      const a = await auth.associate(id);
      if (a) names.set(id, `${a.firstName} ${a.lastName}`.trim() || null);
    } catch { /* shown by Domain ID */ }
  }));
  return names;
}

/**
 * What the Access screen shows: the Admins (CGSONE's as last read, then the fallback Admins from settings) and Senior Leaders,
 * with names, and RTM's last 100 changes, newest first. Throws when CGSONE is set but its history cannot be read.
 */
export async function accessView(deps: AccessDeps): Promise<AccessView> {
  const copy = accessCopy();
  const fallback = [...fallbackAdmins()];
  // An ID in both shows once, as from settings: it cannot be removed on the screen.
  const fromCgsOne = [...copy.admins].filter(id => !fallback.includes(id));
  const seniors = [...copy.seniors];
  const rows = deps.cgs ? await deps.cgs.history(HISTORY_ROWS) : [];
  const names = await namesFor(
    [...fromCgsOne, ...fallback, ...seniors, ...rows.flatMap(r => [r.targetDomainId, r.approvedBy])],
    deps.cgsAuth,
  );
  const person = (source: Person["source"]) => (domainId: string): Person => ({ domainId, name: names.get(domainId) ?? null, source });
  return {
    admins: [...fromCgsOne.map(person("cgsone")), ...fallback.map(person("settings"))],
    seniors: seniors.map(person("cgsone")),
    history: rows.map(r => ({
      action: r.action,
      role: r.role,
      targetDomainId: r.targetDomainId,
      targetName: names.get(r.targetDomainId) ?? null,
      approvedBy: r.approvedBy,
      approvedByName: names.get(r.approvedBy) ?? null,
      approvedAt: r.approvedAt.toISOString(),
    })),
    managedIn: deps.cgs ? "cgsone" : "settings",
  };
}

/**
 * Adds a Domain ID to, or removes it from, an access group on behalf of `me` (an Admin: the caller has checked their real role).
 * A grant needs an active CGSAuth associate; a remove is checked against a fresh read of CGSONE, never the cached copy.
 * Every change is logged in cgsone first; when that fails nothing changes.
 */
export async function changeAccess(
  op: "grant" | "revoke",
  role: AccessRole,
  domainId: unknown,
  me: Me,
  deps: AccessDeps,
): Promise<{ status: 200; lists: AccessView } | Refusal> {
  const { cgs } = deps;
  if (!cgs) return { status: 503, error: SETTINGS_TEXT };
  if (!isAccessRole(role)) return { status: 400, error: INVALID_ROLE_TEXT };
  const id = normalizeDomainId(domainId);
  if (!id) return { status: 400, error: INVALID_ID_TEXT };

  try {
    if (op === "grant") {
      if (!deps.cgsAuth) return { status: 503, error: UNAVAILABLE_TEXT };
      if (!(await deps.cgsAuth.associate(id))) return { status: 404, error: NOT_ASSOCIATE_TEXT };
      if ((await cgs.grant(role, id, me.domainId)) === "already") return { status: 409, error: alreadyText(role) };
    } else {
      if (role === "admin" && fallbackAdmins().has(id)) return { status: 403, error: FALLBACK_TEXT };
      const fresh = await cgs.members();
      const group = role === "admin" ? fresh.admins : fresh.seniors;
      if (!group.includes(id)) return { status: 404, error: notMemberText(role) };
      if (role === "admin" && group.every(a => a === id) && fallbackAdmins().size === 0) return { status: 409, error: LAST_ADMIN_TEXT };
      if ((await cgs.revoke(role, id, me.domainId)) === "absent") return { status: 404, error: notMemberText(role) };
    }
  } catch (e) {
    if (e instanceof AccessLogError) return { status: 500, error: LOG_FAILED_TEXT };
    // Names and messages of errors only: never the Domain IDs involved. A failed write's cause by name and code only, as a
    // database message can quote the document.
    if (e instanceof AccessApplyError) {
      const c = e.cause as { name?: unknown; code?: unknown } | undefined;
      const cause = c && typeof c.name === "string" ? ` (${c.name}${typeof c.code === "number" ? ` ${c.code}` : ""})` : "";
      console.error(`An access ${op} was logged in CGSONE but its membership write failed, so it was not applied: ${errorText(e)}${cause}`);
      return { status: 500, error: LOG_FAILED_TEXT };
    }
    console.error(`An access ${op} failed: ${errorText(e)}`);
    return { status: 503, error: UNAVAILABLE_TEXT };
  }

  // Sign-ins see the change now, not at the next minute's refresh.
  await refreshAccess(cgs);
  try {
    return { status: 200, lists: await accessView(deps) };
  } catch (e) {
    // The change is made, so say so: the lists from the refreshed copy, without the history this time.
    console.error(`Reading the access history after a change failed: ${errorText(e)}`);
    return { status: 200, lists: { ...(await accessView({ ...deps, cgs: null })), managedIn: "cgsone" } };
  }
}

/** /api/access for a signed-in person: Admins only, on their real role (never the one they view as). */
export async function accessRequest(
  method: "GET" | "POST" | "DELETE",
  me: Me,
  body: Record<string, unknown>,
  deps: AccessDeps,
): Promise<{ status: number; body: AccessView | { error: string } }> {
  if (me.role !== "admin") return { status: 403, body: { error: ROLE_DENIED_TEXT } };
  if (method === "GET") {
    try {
      return { status: 200, body: await accessView(deps) };
    } catch (e) {
      console.error(`Reading the access lists failed: ${errorText(e)}`);
      return { status: 503, body: { error: UNAVAILABLE_TEXT } };
    }
  }
  const r = await changeAccess(method === "POST" ? "grant" : "revoke", body.role as AccessRole, body.domainId, me, deps);
  return r.status === 200 ? { status: 200, body: r.lists } : { status: r.status, body: { error: r.error } };
}
