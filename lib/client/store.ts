"use client";

import { create } from "zustand";
import { alertsFor } from "@/lib/alerts";
import type { OrgId } from "@/lib/orgs";
import type { FeedKind, FloorChoice, InitMsg, NudgeEvent, PeopleDirectory, StreamMsg, Role, ToastKind, View } from "@/lib/types";
import { alertWhileHidden, pauseAlerts, syncAlerts } from "./alerts";
import { devOn } from "./devSettings";
import { type ConsoleData, emptyData, mergeMsg } from "./merge";
import { type DeniedKind, deniedOf } from "./signIn";

export interface ToastItem { id: number; kind: ToastKind; title: string; body: string }

/** The stream's data (ConsoleData, merged by mergeMsg) plus what the console keeps about the connection and the viewer. */
interface ConsoleState extends ConsoleData {
  /**
   * connecting: no snapshot yet. unauthorized: nobody is signed in (the browser is on its way to sign-in).
   * no-access / starting: signed in, but not let onto the floor, or the floor is still loading.
   */
  status: "connecting" | "ready" | "unauthorized" | DeniedKind;
  view: View | null;
  /** People for the dev "View as" selector; null when roles come from SSO. */
  people: PeopleDirectory | null;
  feed: FeedKind;
  /** Simulator only: the floor carries real team and agent names. */
  realNames: boolean;
  /** The Genesys org on screen; null on the simulator and in a replay. */
  genesysOrg: OrgId | null;
  /** The floor this session views, and the person's orgs (their role there; connected: the org has a token). */
  floor: FloorChoice | null;
  /** The floor just chosen, until its first snapshot arrives (status "connecting"); null otherwise. */
  loadingFloor: FloorChoice | null;
  orgs: InitMsg["orgs"];
  /** The viewer may open their own simulator and demo floor (real role Admin). */
  canPrivateFloors: boolean;
  /** Demo floor, presenter only: the name of the agent the cue keys move. */
  cueAgent: string | null;
  canCue: boolean;
  /** The signed-in person (real role), for the header. */
  me: { name: string; domainId: string; role: Role } | null;
  toasts: ToastItem[];
  nudge: NudgeEvent | null;
  toast(kind: ToastKind, title: string, body: string): void;
  setNudge(n: NudgeEvent | null): void;
}

const TOAST_MS = 8000;
const MAX_TOASTS = 4;
let toastSeq = 0;
/** The nudge last shown, so a reconnect does not bring back one that was already closed. */
let shownNudge = -1;
/** Alerts are brought in line with the dev switch on the first snapshot after the page loads; a reconnect skips it. */
let alertsSynced = false;
/** A sync is under way: another snapshot arriving meanwhile does not start a second. */
let alertsSyncing = false;

/** Test only: forget that this page has synced alerts. */
export function resetAlertSyncForTests(): void { alertsSynced = false; alertsSyncing = false; }

/** Run once the tab is on screen: now, or when the person comes back to it. */
function whenSeen(fn: () => void): void {
  if (document.visibilityState === "visible") return fn();
  const check = () => { if (document.visibilityState !== "visible") return; document.removeEventListener("visibilitychange", check); fn(); };
  document.addEventListener("visibilitychange", check);
}

export const useConsole = create<ConsoleState>((set, get) => ({
  ...emptyData(),
  status: "connecting", view: null, people: null, feed: "gencloud", realNames: false, genesysOrg: null, floor: null, loadingFloor: null, orgs: [], canPrivateFloors: false, cueAgent: null, canCue: false, me: null,
  toasts: [], nudge: null,
  toast(kind, title, body) {
    const id = ++toastSeq;
    set(s => ({ toasts: [...s.toasts, { id, kind, title, body }].slice(-MAX_TOASTS) }));
    // A toast raised behind the desktop alert is still there when the person opens the console.
    whenSeen(() => setTimeout(() => set(s => ({ toasts: s.toasts.filter(x => x.id !== id) })), TOAST_MS));
    void get;
  },
  setNudge(nudge) { set({ nudge }); },
}));

function apply(msg: StreamMsg) {
  const { toast } = useConsole.getState();
  const init = msg.type === "init" ? (msg as InitMsg) : null;
  const activeNudge = useConsole.getState().nudge;
  const ackedNudge = !!activeNudge && msg.ledger.some(r => r.n === activeNudge.n && r.status === "acked");
  // A snapshot repeats the agent's unacknowledged nudge; a tick only carries new ones.
  // The dev bar's switches can mute nudges, floor toasts and desktop alerts (TODO(prod): see devSettings.ts).
  const nudge = devOn("nudges") ? msg.nudges.filter(e => !init || e.n !== shownNudge).at(-1) : undefined;
  if (nudge) shownNudge = nudge.n;
  useConsole.setState(s => ({
    status: "ready", loadingFloor: null, ...mergeMsg(s, msg),
    ...(init && { view: init.view, people: init.people, feed: init.feed, realNames: init.realNames, genesysOrg: init.genesysOrg ?? null, floor: init.floor ?? null, orgs: init.orgs ?? [], canPrivateFloors: init.canPrivateFloors ?? false, cueAgent: init.cueAgent ?? null, canCue: init.canCue ?? false, me: init.me }),
    ...(ackedNudge ? { nudge: null } : nudge ? { nudge } : null),
  }));
  if (devOn("toasts")) for (const t of msg.toasts) toast(t.kind, t.title, t.body);
  // The first snapshot on a page brings this browser's push subscription in line with the switch: one left over from a
  // build without the dev bar (where alerts are always on) would otherwise keep pushing after the switch is off.
  // Sign-in and sign-out load the page afresh, so a new person always gets this; reconnects skip it once it worked.
  // A failed sync (offline, service worker not ready) is tried again on the next snapshot.
  if (init && !alertsSynced && !alertsSyncing) {
    alertsSyncing = true;
    void (devOn("desktop") ? syncAlerts() : pauseAlerts())
      .then(() => { alertsSynced = true; })
      .catch(() => {})
      .finally(() => { alertsSyncing = false; });
  }
  const role = useConsole.getState().view?.role;
  if (role && !init && devOn("desktop")) alertWhileHidden(alertsFor(role, msg.nudges, msg.toasts));
}

let source: EventSource | null = null;
/** Bumped on every connect/disconnect so a superseded connect() never opens a second stream. */
let attempt = 0;
let retry: ReturnType<typeof setTimeout> | null = null;

/** While the floor is still loading, try again this often. */
const STARTING_RETRY_MS = 15_000;
/** Not on the floor: try again this often, so the person gets back in when the floor changes back. */
const NO_ACCESS_RETRY_MS = 60_000;
/** A stream the server closed (a restart, a session that ended): check again after this long. */
const CLOSED_RETRY_MS = 5_000;

/** Nobody is signed in: go to the sign-in screen, which brings the person back here afterwards. */
export function toSignIn(): void {
  disconnect();
  useConsole.setState({ status: "unauthorized" });
  // A full page load on purpose: after signing in, the console starts again with an empty store.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
}

/** Signed in but not let onto the floor. Keep trying: every 15 seconds while it starts, every minute when not on it. */
export function denied(kind: DeniedKind): void {
  disconnect();
  useConsole.setState({ status: kind, loadingFloor: null });
  retry = setTimeout(() => void connect(), kind === "no-access" ? NO_ACCESS_RETRY_MS : STARTING_RETRY_MS);
}

/** Open the server stream. The browser reconnects by itself and gets a fresh snapshot each time. */
export async function connect(): Promise<void> {
  disconnect();
  const mine = attempt;
  const res = await fetch("/api/session").catch(() => null);
  if (mine !== attempt) return;
  if (res?.status === 401) return toSignIn();
  if (res && !res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    if (mine !== attempt) return;
    const kind = deniedOf(res.status, body.error);
    if (kind) return denied(kind);
  }
  if (useConsole.getState().status !== "ready") useConsole.setState({ status: "connecting" });
  const es = new EventSource("/api/stream");
  source = es;
  es.onmessage = e => apply(JSON.parse(e.data) as StreamMsg);
  // A network drop reconnects by itself. A refusal (401, 403, 503) closes the stream for good: ask /api/session why.
  es.onerror = () => {
    if (es !== source || es.readyState !== EventSource.CLOSED) return;
    source = null;
    retry = setTimeout(() => void connect(), CLOSED_RETRY_MS);
  };
}

/**
 * A floor was just chosen: drop the old floor's data from view and say which floor is loading, until the new
 * stream's first snapshot. connect() alone keeps a "ready" console as it is, so a routine reconnect does not flash.
 */
export function loadFloor(floor: FloorChoice): Promise<void> {
  useConsole.setState({ status: "connecting", loadingFloor: floor, nudge: null });
  return connect();
}

export function disconnect(): void {
  attempt++;
  if (retry) clearTimeout(retry);
  retry = null;
  source?.close();
  source = null;
}
