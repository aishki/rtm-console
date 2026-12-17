"use client";

import type { CsvCols, MappedState } from "@/lib/csv/parse";
import type { ImportSummary } from "@/lib/import/floor";
import type { OrgId } from "@/lib/orgs";
import type { AgentState, FeedKind, FloorChoice, Incident, InitMsg, Instance, InvAction, Place, QueueMapResult, ReplayMeta, Role, Rule, RuleOverride, View } from "@/lib/types";
import type { AccessRole } from "@/lib/server/auth/cgsone";
import type { AccessPage, ImportPage, ImportPreview } from "@/lib/server/auth/access";
import type { DevStatus } from "@/lib/server/devStatus";
import type { OverridePatch } from "@/lib/engine/overrides";
import type { RowsPage } from "@/lib/server/ledgerPage";
import { type ListFilter, withFilter } from "@/lib/listFilters";
import { pauseAlerts } from "./alerts";
import { deniedOf } from "./signIn";
import { connect, denied, disconnect, loadFloor, toSignIn, useConsole } from "./store";

/** What /api/admin/token answers when it keeps a token: whose it is, and the queues it can watch. */
export interface TokenSaved { ok: true; who: string | null; genesysOrg: string | null; queues: number; forbidden?: number }

/** A refusal from the API. `details` lists every problem when the server found several. */
export class ApiError extends Error {
  constructor(message: string, readonly details: string[] = [message]) { super(message); }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Signed out, or no longer let onto the floor: the whole console changes, not just this action.
    if (res.status === 401) toSignIn();
    const kind = deniedOf(res.status, data.error);
    if (kind) denied(kind);
    const message = typeof data.error === "string" ? data.error : `Request failed (${res.status}).`;
    throw new ApiError(message, Array.isArray(data.errors) ? data.errors : [message]);
  }
  return data as T;
}
const post = <T,>(path: string, body?: unknown) =>
  call<T>(path, { method: "POST", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Run an action; a refusal from the server surfaces as a toast. Resolves to undefined on failure. */
export async function attempt<T>(action: Promise<T>): Promise<T | undefined> {
  try { return await action; } catch (e) {
    useConsole.getState().toast("warn", "That did not go through", e instanceof Error ? e.message : "Try again.");
    return undefined;
  }
}

const accessBody = (method: "POST" | "DELETE", domainId: string, role: AccessRole): RequestInit =>
  ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ domainId, role }) });

const fileForm = (file: File): FormData => { const form = new FormData(); form.set("file", file); return form; };

/** Reads one page of a list the server keeps, for the viewer's span, after the search and filters. */
const pageOf = <T>(base: string) => (filter: ListFilter, page: number, size: number) => {
  const path = withFilter(base, filter);
  return call<RowsPage<T>>(`${path}${path.includes("?") ? "&" : "?"}page=${page}&size=${size}`);
};

export const api = {
  /** One page of the Instance Ledger. */
  ledgerPage: pageOf<Instance>("/api/ledger"),
  /** One page of the investigation register. */
  incidentPage: pageOf<Incident>("/api/incidents"),
  /** Developers (rtmdevs) only: who holds Admin and Senior Leader access, and the history of changes. */
  access: () => call<AccessPage>("/api/access"),
  grantAccess: (domainId: string, role: AccessRole) => call<AccessPage>("/api/access", accessBody("POST", domainId, role)),
  revokeAccess: (domainId: string, role: AccessRole) => call<AccessPage>("/api/access", accessBody("DELETE", domainId, role)),
  /** Add everyone in a CSV file (domain id, role) who holds no role yet. */
  importAccess: (file: File) => call<ImportPage>("/api/access/import", { method: "POST", body: fileForm(file) }),
  /** What that import would do to each row, checked against the roster. Changes nothing. */
  previewAccess: (file: File) => call<ImportPreview>("/api/access/import/preview", { method: "POST", body: fileForm(file) }),
  /** Developers only: this server's feeds, tokens, streams, write queue and database (the Developer area). */
  devStatus: () => call<DevStatus>("/api/dev/status"),
  /**
   * Save a Genesys bearer token for one org; its live feed reconnects with it. Needs the admin secret. Not through
   * call(): a wrong secret answers 401, which must not send the developer to sign-in.
   */
  async saveToken(org: OrgId, secret: string, token: string): Promise<TokenSaved> {
    const res = await fetch("/api/admin/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret, token, org }) });
    const j = (await res.json().catch(() => ({}))) as Partial<TokenSaved> & { error?: string };
    if (!res.ok || !j.ok) throw new ApiError(j.error ?? `Request failed (${res.status}).`);
    return j as TokenSaved;
  },
  /** Dev "View as": switch role or person, then re-open the stream for the new span. */
  async setView(role: Role, who: string | null) {
    const { view } = await post<{ view: View }>("/api/session", { role, who });
    useConsole.setState({ view, nudge: null });
    await connect();
    return view;
  },
  /**
   * Choose the floor this session views: one of the person's orgs, or (developers) their own simulator or demo floor.
   * Nobody else's console changes. The stream is re-opened at once onto the new floor. `notice` says why an org
   * shows nothing yet (no token, or still starting).
   */
  async setFloor(floor: FloorChoice) {
    const res = await post<{ floor: FloorChoice; feed: FeedKind | null; genesysOrg: OrgId | null; realNames: boolean; cueAgent: string | null; notice: string | null }>("/api/floor", { floor });
    // The old floor's data leaves the screen and the new floor shows as loading until its first snapshot.
    await loadFloor(floor);
    return res;
  },
  /**
   * What the floor switcher offers, read without the stream: the starting and no-access pages have none. `floor` is
   * null when the person is not let in (they then have no orgs to switch to).
   */
  floors: () => call<{ floor: FloorChoice | null; orgs: InitMsg["orgs"]; canPrivateFloors: boolean }>("/api/floor"),
  /** Demo floor: move the cue agent to their next strike ("next") or pick a fresh one ("reset"). */
  async demoCue(action: "next" | "reset") {
    const res = await post<{ cueAgent: string | null; strikes: number }>("/api/demo/cue", { action });
    useConsole.setState({ cueAgent: res.cueAgent });
    return res;
  },
  /** Dev "View as": every agent's current state, for the person box. */
  peopleStates: () => call<{ states: Record<string, AgentState> }>("/api/session/states"),
  ack: (n: number) => post<{ instance: Instance }>(`/api/instances/${n}/ack`),
  ackAll: () => post<{ count: number }>("/api/instances/ack-all"),
  comment: (n: number, text: string, ack: boolean) => post<{ instance: Instance }>(`/api/instances/${n}/comment`, { text, ack }),
  /** `value` is the disposition for "record", the notes for "note" and the closing note for "close". */
  incident: (inc: string, action: InvAction, value?: string) => post<{ incident: Incident }>(`/api/incidents/${encodeURIComponent(inc)}`, action === "record" ? { action, disposition: value } : { action, text: value }),
  patchRule: (id: Rule["id"], patch: Partial<Pick<Rule, "thr" | "sev" | "route" | "on">>) =>
    call<{ rule: Rule }>("/api/rules", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...patch }) }),
  /** Change a rule's override for a Tower, Sub-Tower or LOB; null takes a setting back to the level above. */
  patchOverride: (id: Rule["id"], scope: Place, patch: OverridePatch) =>
    call<{ rule: Rule; override: RuleOverride | null }>("/api/rules", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, scope, ...patch }) }),
  /** Check a filled-in Excel template without starting a replay. */
  validateImport(file: File) {
    const form = new FormData();
    form.set("file", file);
    return call<{ summary: ImportSummary; warnings: string[] }>("/api/import/validate", { method: "POST", body: form });
  },
  /** Start a replay from an Excel template, or from a CSV export with its column and status mapping. */
  async startReplay(file: File, csv?: { cols: CsvCols; smap: Record<string, MappedState> }) {
    const form = new FormData();
    form.set("file", file);
    if (csv) {
      form.set("cols", JSON.stringify(csv.cols));
      form.set("smap", JSON.stringify(csv.smap));
    }
    const res = await call<{ view: View; replay: ReplayMeta }>("/api/replay", { method: "POST", body: form });
    useConsole.setState({ nudge: null });
    await connect();
    return res;
  },
  /** Admin: replace the queue-to-LOB mapping for the towers in the WFM workbook. */
  uploadQueueMap(file: File) {
    const form = new FormData();
    form.set("file", file);
    return call<QueueMapResult>("/api/admin/queue-map", { method: "POST", body: form });
  },
  async exitReplay() {
    await call<{ ok: true }>("/api/replay", { method: "DELETE" });
    await connect();
  },
};

/** A sign-in route's answer: what it returned, or the server's own error text to show as-is. */
export type AuthResult<T> = (T & { ok: true }) | { ok: false; status: number; error: string };

const NETWORK_ERROR = "Request failed. Check that the server is running.";

/** POST to a sign-in route. Unlike `call`, a 401, 403 or 503 here is an answer for the form, not a console state. */
async function authPost<T>(path: string, body: unknown): Promise<AuthResult<T>> {
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ...(data as T), ok: true };
    return { ok: false, status: res.status, error: typeof data.error === "string" ? data.error : `Request failed (${res.status}).` };
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR };
  }
}

/** Sign-in step 1: would this Domain ID get in? Answers with the initials for the "Signing in as" card. */
export const checkDomainId = (domainId: string) => authPost<{ domainId: string; initials: string }>("/api/login/check", { domainId });

/** Sign-in step 2: sets the session cookie and answers with where to go. */
export const signIn = (domainId: string, password: string, next: string | undefined) =>
  authPost<{ next: string }>("/api/login", { domainId, password, next });

/**
 * Sign out: drop this browser's push subscription first (here and on the server), so a shared floor PC stops getting
 * this person's alerts, then end the session and go to the sign-in screen. Each step is best effort; the last always runs.
 */
export async function signOut(): Promise<void> {
  disconnect();
  await Promise.race([pauseAlerts().catch(() => {}), new Promise(r => setTimeout(r, 3000))]);
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  // A full page load on purpose: the next person starts with an empty store and no open stream.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/");
}

/** Save a server export; the route sets the file name. */
export function download(url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  a.click();
}

/** Save text generated in the browser (the sample CSV). */
export function downloadText(text: string, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}
