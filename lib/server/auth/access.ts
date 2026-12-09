import { ACCESS_ROLES, AccessApplyError, AccessLogError, FIELD, GROUP, cgsOne, type AccessRole, type CgsOne, type GrantRow } from "./cgsone";
import type { CgsAuth } from "./cgsauth";
import { normalizeDomainId } from "./domainId";
import { accessLock } from "./accessLock";
import { fallbackAdmins } from "./fallback";
import type { Me } from "./sessions";

// The five access groups (the pilot: Admins, Senior Leaders, Managers, Team Leads, agents) and the developers (rtmdevs) as
// last read from CGSONE, kept in memory so every sign-in and request stays synchronous.
// On globalThis: instrumentation (boot) and route bundles load separate copies of this module.
interface AccessState {
  admins: Set<string>;
  seniors: Set<string>;
  mgrs: Set<string>;
  tls: Set<string>;
  agents: Set<string>;
  devs: Set<string>;
  loadedAt: Date | null;
  timer?: ReturnType<typeof setInterval>;
  /** True while the last successful read had every access group empty (so the warning is logged on change only). */
  empty?: boolean;
  /** Bumped by every change that reached CGSONE; a read that began before a bump is stale and is discarded. */
  gen: number;
}
const g = globalThis as unknown as { __accessCopy?: AccessState };
const state = (): AccessState => (g.__accessCopy ??= {
  admins: new Set(), seniors: new Set(), mgrs: new Set(), tls: new Set(), agents: new Set(), devs: new Set(), loadedAt: null, gen: 0,
});

export const REFRESH_MS = 60_000;
export const FIRST_READ_MS = 5_000;

/** Whether a Domain ID is in rtmdevs, as last read: developers may use "View as" and the Access screen, whatever their role. */
export const isDev = (domainId: string): boolean => state().devs.has(domainId);

export type AccessCopy = Pick<AccessState, "admins" | "seniors" | "mgrs" | "tls" | "agents" | "devs" | "loadedAt">;

export const accessCopy = (): AccessCopy => {
  const { admins, seniors, mgrs, tls, agents, devs, loadedAt } = state();
  return { admins, seniors, mgrs, tls, agents, devs, loadedAt };
};

/** Reads the groups (from `given`, else this process's CGSONE). On success replaces the copy and returns true; on failure logs, keeps the last good copy and returns false. */
export async function refreshAccess(given?: CgsOne | null): Promise<boolean> {
  try {
    // Inside the try: opening the client can throw too, and that must keep the last good copy as well.
    const cgs = given === undefined ? cgsOne() : given;
    if (!cgs) return false;
    const startedAt = state().gen;
    const members = await cgs.members();
    const s = state();
    // A change landed while this read was in flight: the read may predate it, so it must not overwrite the newer copy.
    if (s.gen !== startedAt) return false;
    for (const r of ACCESS_ROLES) s[FIELD[r]] = new Set(members[FIELD[r]]);
    s.devs = new Set(members.devs);
    s.loadedAt = new Date();
    const empty = ACCESS_ROLES.every(r => members[FIELD[r]].length === 0);
    if (empty && !s.empty) {
      console.warn(`CGSONE access read succeeded but the access groups (${ACCESS_ROLES.map(r => GROUP[r]).join(", ")}) are all empty, so only the fallback Admins can sign in; check the group names and collection if this is not a first deploy`);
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
/** The membership write failed after the change was logged: it may or may not have taken effect. */
export const APPLY_UNCERTAIN_TEXT = "This change was recorded but may not have been applied. Reload the page to check.";
export const DEVS_ONLY_TEXT = "The Access screen is for developers only.";
export const ACCESS_LOCKED_TEXT = "Adding and removing people is limited to designated access managers.";
const INVALID_ID_TEXT = "Enter a Domain ID: two letters and five digits.";
const INVALID_ROLE_TEXT = "Choose Admin, Senior Leader, Manager, Team Lead or Agent.";
const FALLBACK_TEXT = "This Admin is set in server settings and cannot be removed here.";
const LABEL: Record<AccessRole, string> = { admin: "an Admin", senior: "a Senior Leader", mgr: "a Manager", tl: "a Team Lead", agent: "an Agent" };
const alreadyText = (role: AccessRole) => `This person is already ${LABEL[role]}.`;
const notMemberText = (role: AccessRole) => `This person is not ${LABEL[role]}.`;

/** A change could not reach CGS One: nothing was changed. */
export const CHANGE_UNREACHABLE_TEXT = "CGS One cannot be reached right now. Nothing was changed; try again shortly.";
/** The screen cannot be shown: CGS One cannot be reached and nothing was ever read from it. */
export const VIEW_UNREACHABLE_TEXT = "CGS One cannot be reached right now. Try again shortly.";

export const HISTORY_ROWS = 100;
/** At most this many CGSAuth name lookups at once. */
export const NAME_LOOKUPS = 10;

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
export interface AccessView {
  admins: Person[];
  seniors: Person[];
  mgrs: Person[];
  tls: Person[];
  agents: Person[];
  history: HistoryRow[];
  managedIn: "cgsone" | "settings";
  /** True when CGSONE is set but its history could not be read (the lists are then the last good copy). */
  historyUnavailable?: boolean;
}

/** A change just made, laid over the cached lists when they could not be re-read after it. */
interface Adjust { op: "grant" | "revoke"; role: AccessRole; id: string }

type Refusal = { status: 400 | 403 | 404 | 409 | 500 | 503; error: string };

export const isAccessRole = (x: unknown): x is AccessRole => typeof x === "string" && Object.hasOwn(GROUP, x);

const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : "unknown error");

/** Names for Domain IDs from CGSAuth: each unique ID looked up once, at most 10 at a time; null when not an active associate or the lookup fails. */
async function namesFor(ids: Iterable<string>, auth: CgsAuth | null): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)];
  const names = new Map<string, string | null>(unique.map(id => [id, null]));
  if (!auth) return names;
  let next = 0;
  let broken = false;
  const worker = async () => {
    while (!broken && next < unique.length) {
      const id = unique[next++];
      try {
        const a = await auth.associate(id);
        if (a) names.set(id, `${a.firstName} ${a.lastName}`.trim() || null);
      } catch {
        // CGSAuth is failing, not just missing this person: stop asking; the rest show by Domain ID.
        broken = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(NAME_LOOKUPS, unique.length) }, worker));
  return names;
}

/**
 * What the Access screen shows: the Admins (CGSONE's as last read, then the fallback Admins from settings), Senior Leaders,
 * Managers, Team Leads and agents, with names, and RTM's last 100 changes, newest first. When the history cannot be read the lists still come (from the
 * in-memory copy) with `history: []` and `historyUnavailable: true`.
 */
export async function accessView(deps: AccessDeps, adjust?: Adjust): Promise<AccessView> {
  const copy = accessCopy();
  const sets = Object.fromEntries(ACCESS_ROLES.map(r => [r, new Set(copy[FIELD[r]])])) as Record<AccessRole, Set<string>>;
  if (adjust) {
    if (adjust.op === "grant") sets[adjust.role].add(adjust.id);
    else sets[adjust.role].delete(adjust.id);
  }
  const fallback = [...fallbackAdmins()];
  // An ID in both shows once, as from settings: it cannot be removed on the screen.
  const fromCgsOne = [...sets.admin].filter(id => !fallback.includes(id));
  const others = (["senior", "mgr", "tl", "agent"] as const).flatMap(r => [...sets[r]]);
  let rows: GrantRow[] = [];
  let historyUnavailable = false;
  if (deps.cgs) {
    try {
      rows = await deps.cgs.history(HISTORY_ROWS);
    } catch (e) {
      console.error(`Reading the access history from CGSONE failed: ${errorText(e)}`);
      historyUnavailable = true;
    }
  }
  const names = await namesFor(
    [...fromCgsOne, ...fallback, ...others, ...rows.flatMap(r => [r.targetDomainId, r.approvedBy])],
    deps.cgsAuth,
  );
  const person = (source: Person["source"]) => (domainId: string): Person => ({ domainId, name: names.get(domainId) ?? null, source });
  return {
    admins: [...fromCgsOne.map(person("cgsone")), ...fallback.map(person("settings"))],
    seniors: [...sets.senior].map(person("cgsone")),
    mgrs: [...sets.mgr].map(person("cgsone")),
    tls: [...sets.tl].map(person("cgsone")),
    agents: [...sets.agent].map(person("cgsone")),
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
    ...(historyUnavailable ? { historyUnavailable: true } : {}),
  };
}

// Changes run one at a time (the server is one process), so two Admins removing each other at the same moment cannot both
// pass the last-Admin check. A removal made at the same moment on cgsone's own screens is out of scope.
// On globalThis: route bundles load separate copies of this module (R1).
const q = globalThis as unknown as { __accessQueue?: Promise<unknown> };
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = (q.__accessQueue ?? Promise.resolve()).then(task, task);
  q.__accessQueue = run.catch(() => {});
  return run;
}

/**
 * Adds a Domain ID to, or removes it from, an access group on behalf of `me` (a developer: the caller has checked rtmdevs).
 * A grant needs an active CGSAuth associate; a remove is checked against a fresh read of CGSONE, never the cached copy.
 * Every change is logged in cgsone first; when that fails nothing changes. Changes run one at a time.
 */
export async function changeAccess(
  op: "grant" | "revoke",
  role: AccessRole,
  domainId: unknown,
  me: Me,
  deps: AccessDeps,
): Promise<{ status: 200; lists: AccessView } | Refusal> {
  const { cgs } = deps;
  if (!mayChangeAccess(me)) return { status: 403, error: ACCESS_LOCKED_TEXT };
  if (!cgs) return { status: 503, error: SETTINGS_TEXT };
  if (!isAccessRole(role)) return { status: 400, error: INVALID_ROLE_TEXT };
  const id = normalizeDomainId(domainId);
  if (!id) return { status: 400, error: INVALID_ID_TEXT };
  return oneAtATime(() => applyChange(op, role, id, me, { ...deps, cgs }));
}

async function applyChange(
  op: "grant" | "revoke",
  role: AccessRole,
  id: string,
  me: Me,
  deps: AccessDeps & { cgs: CgsOne },
): Promise<{ status: 200; lists: AccessView } | Refusal> {
  const { cgs } = deps;
  // No re-check of the actor here: the right to change access comes from rtmdevs, which no change made here can touch.
  try {
    if (op === "grant") {
      if (!deps.cgsAuth) return { status: 503, error: CHANGE_UNREACHABLE_TEXT };
      if (!(await deps.cgsAuth.associate(id))) return { status: 404, error: NOT_ASSOCIATE_TEXT };
      if ((await cgs.grant(role, id, me.domainId)) === "already") return { status: 409, error: alreadyText(role) };
    } else {
      if (role === "admin" && fallbackAdmins().has(id)) return { status: 403, error: FALLBACK_TEXT };
      const fresh = await cgs.members();
      const group = fresh[FIELD[role]];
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
      state().gen++;
      await refreshAccess(cgs);
      return { status: 500, error: APPLY_UNCERTAIN_TEXT };
    }
    console.error(`An access ${op} failed: ${errorText(e)}`);
    return { status: 503, error: CHANGE_UNREACHABLE_TEXT };
  }

  state().gen++;
  // Sign-ins see the change now, not at the next minute's refresh. If the re-read fails twice, the Admin still sees their
  // change: the cached lists with it laid over (the next good refresh replaces them).
  const refreshed = (await refreshAccess(cgs)) || (await refreshAccess(cgs));
  return { status: 200, lists: await accessView(deps, refreshed ? undefined : { op, role, id }) };
}

/** Whether `me` (a developer) may add and remove people: every developer, or while access is locked only the named managers (accessLock). */
export function mayChangeAccess(me: Me): boolean {
  const lock = accessLock();
  return !lock.locked || lock.managers.has(me.domainId);
}

/** What the Access screen is sent: the lists, and whether this developer may add and remove people. */
export type AccessPage = AccessView & { canChange: boolean };

/**
 * /api/access for a signed-in person: developers (rtmdevs) only, whatever their role or the role they view as. Until the groups
 * have been read nobody is known to be one, so the first request reads them (503 when CGSONE cannot be reached).
 */
export async function accessRequest(
  method: "GET" | "POST" | "DELETE",
  me: Me,
  body: Record<string, unknown>,
  deps: AccessDeps,
): Promise<{ status: number; body: AccessPage | { error: string } }> {
  // Nothing read yet (a failed first read at boot, say): try now rather than refuse everyone, or show empty lists.
  // During an outage the screen keeps working from the last good copy; with no copy at all there is nothing true to show.
  if (deps.cgs && !accessCopy().loadedAt && !(await refreshAccess(deps.cgs))) return { status: 503, body: { error: VIEW_UNREACHABLE_TEXT } };
  if (!isDev(me.domainId)) return { status: 403, body: { error: DEVS_ONLY_TEXT } };
  if (method === "GET") {
    return { status: 200, body: { ...(await accessView(deps)), canChange: mayChangeAccess(me) } };
  }
  const r = await changeAccess(method === "POST" ? "grant" : "revoke", body.role as AccessRole, body.domainId, me, deps);
  return r.status === 200 ? { status: 200, body: { ...r.lists, canChange: mayChangeAccess(me) } } : { status: r.status, body: { error: r.error } };
}
