import { ACCESS_ROLES, AccessApplyError, AccessLogError, FIELD, GROUP, cgsOne, type AccessRole, type CgsOne, type GrantRow } from "./cgsone";
import type { CgsAuth, RosterEntry, Standing } from "./cgsauth";
import { normalizeDomainId } from "./domainId";
import { accessLock } from "./accessLock";
import { fallbackAdmins } from "./fallback";
import type { Me } from "./sessions";
import { groupRole } from "@/lib/engine/identity";
import { type QueueSpot, reachByDomainId } from "@/lib/engine/accessPlaces";
import type { Floor } from "@/lib/engine/scope";
import type { Place } from "@/lib/types";
import { ROLE_LABEL } from "@/lib/client/accessText";
import { type FileRow, parseAccessCsv, planImport } from "@/lib/access/csvImport";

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
export const TERMINATED_TEXT = "This associate is terminated.";
export const INACTIVE_TEXT = "This associate's account is disabled.";
export const ON_LEAVE_TEXT = "This associate is on leave.";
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

/** `floors`: the connected orgs' floors, which give Managers, Team Leads and agents their Towers, LOBs and queues (none when left out). */
export interface AccessDeps { cgs: CgsOne | null; cgsAuth: CgsAuth | null; floors?: { floor: Pick<Floor, "agents" | "people" | "members"> | null }[] }
/**
 * Someone on an access list. `places`, for Managers, Team Leads and agents only: the Towers, Sub-Towers and LOBs the floors put
 * them in (an agent's queues; a leader's agents); empty when on a floor with no mapped queues; null when on no floor (they
 * cannot sign in until they are). `spots`: their queues, each with its agent's Tower and LOB, under the same rules. Admins and
 * Senior Leaders have neither: they see every tower.
 */
export interface Person { domainId: string; name: string | null; source: "cgsone" | "settings"; places?: Place[] | null; spots?: QueueSpot[] | null }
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
export async function accessView(deps: AccessDeps, adjust: Adjust[] = []): Promise<AccessView> {
  const copy = accessCopy();
  const sets = Object.fromEntries(ACCESS_ROLES.map(r => [r, new Set(copy[FIELD[r]])])) as Record<AccessRole, Set<string>>;
  for (const a of adjust) {
    if (a.op === "grant") sets[a.role].add(a.id);
    else sets[a.role].delete(a.id);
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
  const reach = reachByDomainId(deps.floors ?? []);
  const placed = (domainId: string): Person => {
    const r = reach.get(domainId);
    return { ...person("cgsone")(domainId), places: r?.places ?? null, spots: r?.spots ?? null };
  };
  return {
    admins: [...fromCgsOne.map(person("cgsone")), ...fallback.map(person("settings"))],
    seniors: [...sets.senior].map(person("cgsone")),
    mgrs: [...sets.mgr].map(placed),
    tls: [...sets.tl].map(placed),
    agents: [...sets.agent].map(placed),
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
    if (e instanceof AccessApplyError) {
      logNotApplied(op, e);
      state().gen++;
      await refreshAccess(cgs);
      return { status: 500, error: APPLY_UNCERTAIN_TEXT };
    }
    console.error(`An access ${op} failed: ${errorText(e)}`);
    return { status: 503, error: CHANGE_UNREACHABLE_TEXT };
  }

  return { status: 200, lists: await viewAfter([{ op, role, id }], { ...deps, cgs }) };
}

/** Names and messages of errors only: never the Domain IDs involved. The cause by name and code only, as a database message can quote the document. */
function logNotApplied(op: "grant" | "revoke", e: AccessApplyError): void {
  const c = e.cause as { name?: unknown; code?: unknown } | undefined;
  const cause = c && typeof c.name === "string" ? ` (${c.name}${typeof c.code === "number" ? ` ${c.code}` : ""})` : "";
  console.error(`An access ${op} was logged in CGSONE but its membership write failed, so it was not applied: ${errorText(e)}${cause}`);
}

/** The lists after changes. Sign-ins see them now, not at the next minute's refresh. If the re-read fails twice, the cached lists come with the changes laid over (the next good refresh replaces them). */
async function viewAfter(changes: Adjust[], deps: AccessDeps & { cgs: CgsOne }): Promise<AccessView> {
  state().gen++;
  const refreshed = (await refreshAccess(deps.cgs)) || (await refreshAccess(deps.cgs));
  return accessView(deps, refreshed ? [] : changes);
}

// ---- Importing many people from a CSV file (the rules for each row are in lib/access/csvImport.ts).

/** A row as answered: `role` is its label, or as typed when it is not a role; `name` the associate it matched, if any. */
interface RowBase { line: number; domainId: string; role: string; name: string | null; reason?: string; warning?: string }
/** What an import would do with a row. */
export type PreviewRow = RowBase & { outcome: "ready" | "skipped" | "rejected" };
/** What an import did with a row. */
export type ImportRow = RowBase & { outcome: "added" | "skipped" | "rejected" | "failed" };
export interface ImportPreview { rows: PreviewRow[] }
export interface ImportPage { rows: ImportRow[]; page: AccessPage }

type Answer<T> = { status: number; body: T | { error: string } };
type ImportDeps = AccessDeps & { cgs: CgsOne; cgsAuth: CgsAuth };
const refuse = (status: number, error: string) => ({ status, body: { error } });
const importUnreachable = (e: unknown) => {
  console.error(`An access import could not be checked; nothing was changed: ${errorText(e)}`);
  return refuse(503, CHANGE_UNREACHABLE_TEXT);
};

/** The gate both import requests share (the same as adding one person), then the file's rows and the roster entries they match. Throws when the roster cannot be read. */
async function openImport(me: Me, text: string, deps: AccessDeps): Promise<{ refused: Answer<never> } | { deps: ImportDeps; rows: FileRow[]; roster: Map<string, RosterEntry> }> {
  const gate = await accessGate(me, deps);
  if (gate) return { refused: gate };
  if (!mayChangeAccess(me)) return { refused: refuse(403, ACCESS_LOCKED_TEXT) };
  const { cgs, cgsAuth } = deps;
  if (!cgs) return { refused: refuse(503, SETTINGS_TEXT) };
  if (!cgsAuth) return { refused: refuse(503, CHANGE_UNREACHABLE_TEXT) };
  const file = parseAccessCsv(text);
  if (!file.ok) return { refused: refuse(400, file.error) };
  return { deps: { cgs, cgsAuth, floors: deps.floors }, rows: file.rows, roster: await cgsAuth.roster(file.rows.map(r => r.domainId)) };
}

const BARRED: Partial<Record<Standing, string>> = { terminated: TERMINATED_TEXT, inactive: INACTIVE_TEXT };

/** Decides every row: the file's own rules, who already holds a role (read fresh), and the roster. `access` is the role to grant on a "ready" row. */
async function checkRows(rows: FileRow[], roster: Map<string, RosterEntry>, cgs: CgsOne): Promise<(PreviewRow & { access?: AccessRole })[]> {
  const m = await cgs.members();
  const lists = {
    admins: new Set([...m.admins, ...fallbackAdmins()]), seniors: new Set(m.seniors), mgrs: new Set(m.mgrs), tls: new Set(m.tls), agents: new Set(m.agents),
  };
  return planImport(rows, id => groupRole(id, lists)).map(r => {
    const who = roster.get(r.domainId);
    const base = { line: r.line, domainId: r.domainId, name: who ? `${who.firstName} ${who.lastName}`.trim() || null : null };
    if (r.outcome === "rejected") return { ...base, role: r.role, outcome: r.outcome, reason: r.reason };
    const role = r.outcome === "ready" ? ROLE_LABEL[r.role] : r.role;
    const barred = who ? BARRED[who.standing] : NOT_ASSOCIATE_TEXT;
    if (barred) return { ...base, role, outcome: "rejected", reason: barred };
    if (r.outcome !== "ready") return { ...base, role, outcome: r.outcome, reason: r.reason };
    return { ...base, role, outcome: "ready", access: r.role, ...(who?.standing === "leave" ? { warning: ON_LEAVE_TEXT } : {}) };
  });
}

/** /api/access/import/preview: what importing this file would do to each row. Changes nothing. */
export async function previewRequest(me: Me, text: string, deps: AccessDeps): Promise<Answer<ImportPreview>> {
  try {
    const open = await openImport(me, text, deps);
    if ("refused" in open) return open.refused;
    return { status: 200, body: { rows: await checkRows(open.rows, open.roster, open.deps.cgs) } };
  } catch (e) { return importUnreachable(e); }
}

/**
 * /api/access/import: adds everyone in the file who holds no role yet and may be added, under the same gate as adding one
 * person. It decides every row again (the preview may be old). Nobody's existing role is changed. Rows that cannot be added
 * are answered with why; the rest still go ahead.
 */
export async function importRequest(me: Me, text: string, deps: AccessDeps): Promise<Answer<ImportPage>> {
  let open: Awaited<ReturnType<typeof openImport>>;
  // The roster is read before the queue, so a long file does not hold up other changes.
  try { open = await openImport(me, text, deps); } catch (e) { return importUnreachable(e); }
  if ("refused" in open) return open.refused;
  const { rows: fileRows, roster, deps: { cgs, cgsAuth } } = open;

  return oneAtATime(async () => {
    let checked: Awaited<ReturnType<typeof checkRows>>;
    try { checked = await checkRows(fileRows, roster, cgs); } catch (e) { return importUnreachable(e); }

    const failed = new Map<AccessRole, string>();
    const changes: Adjust[] = [];
    for (const role of ACCESS_ROLES) {
      const ids = checked.filter(r => r.access === role).map(r => r.domainId);
      if (ids.length === 0) continue;
      try {
        for (const id of await cgs.grantMany(role, ids, me.domainId)) changes.push({ op: "grant", role, id });
      } catch (e) {
        if (e instanceof AccessApplyError) logNotApplied("grant", e);
        else console.error(`An access import could not add one role: ${errorText(e)}`);
        failed.set(role, e instanceof AccessApplyError ? APPLY_UNCERTAIN_TEXT : e instanceof AccessLogError ? LOG_FAILED_TEXT : CHANGE_UNREACHABLE_TEXT);
      }
    }

    const added = new Set(changes.map(c => c.id));
    const rows = checked.map(({ access, outcome, ...row }): ImportRow => {
      if (outcome !== "ready" || !access) return { ...row, outcome: outcome === "ready" ? "failed" : outcome };
      const error = failed.get(access);
      if (error) return { ...row, outcome: "failed", reason: error };
      return added.has(row.domainId) ? { ...row, outcome: "added" } : { ...row, outcome: "skipped", reason: alreadyText(access) };
    });
    const after = { cgs, cgsAuth, floors: deps.floors };
    const lists = changes.length || failed.size ? await viewAfter(changes, after) : await accessView(after);
    return { status: 200, body: { rows, page: { ...lists, canChange: mayChangeAccess(me) } } };
  });
}

/** Whether `me` (a developer) may add and remove people: every developer, or while access is locked only the named managers (accessLock). */
export function mayChangeAccess(me: Me): boolean {
  const lock = accessLock();
  return !lock.locked || lock.managers.has(me.domainId);
}

/** What the Access screen is sent: the lists, and whether this developer may add and remove people. */
export type AccessPage = AccessView & { canChange: boolean };

/**
 * Who may use /api/access: developers (rtmdevs) only, whatever their role or the role they view as. Until the groups have been
 * read nobody is known to be one, so the first request reads them (503 when CGSONE cannot be reached). Null: let them in.
 */
async function accessGate(me: Me, deps: AccessDeps): Promise<{ status: number; body: { error: string } } | null> {
  // Nothing read yet (a failed first read at boot, say): try now rather than refuse everyone, or show empty lists.
  // During an outage the screen keeps working from the last good copy; with no copy at all there is nothing true to show.
  if (deps.cgs && !accessCopy().loadedAt && !(await refreshAccess(deps.cgs))) return { status: 503, body: { error: VIEW_UNREACHABLE_TEXT } };
  return isDev(me.domainId) ? null : { status: 403, body: { error: DEVS_ONLY_TEXT } };
}

/** /api/access for a signed-in person: the lists, or one person added or removed. */
export async function accessRequest(
  method: "GET" | "POST" | "DELETE",
  me: Me,
  body: Record<string, unknown>,
  deps: AccessDeps,
): Promise<{ status: number; body: AccessPage | { error: string } }> {
  const gate = await accessGate(me, deps);
  if (gate) return gate;
  if (method === "GET") {
    return { status: 200, body: { ...(await accessView(deps)), canChange: mayChangeAccess(me) } };
  }
  const r = await changeAccess(method === "POST" ? "grant" : "revoke", body.role as AccessRole, body.domainId, me, deps);
  return r.status === 200 ? { status: 200, body: { ...r.lists, canChange: mayChangeAccess(me) } } : { status: r.status, body: { error: r.error } };
}
