"use client";

import { create } from "zustand";
import { mergeAgents } from "@/lib/agentTimes";
import { alertsFor } from "@/lib/alerts";
import type { QueueMapRow } from "@/lib/import/queueMap";
import type { OrgId } from "@/lib/orgs";
import type { AgentLeads, AgentView, FeedKind, Incident, InitMsg, Instance, NudgeEvent, PeopleDirectory, Queue, QueueCounts, ReplayMeta, Rule, StreamMsg, Role, Team, ToastKind, View } from "@/lib/types";
import { alertWhileHidden, pauseAlerts, syncAlerts } from "./alerts";
import { devOn } from "./devSettings";
import { type DeniedKind, deniedOf } from "./signIn";

export interface ToastItem { id: number; kind: ToastKind; title: string; body: string }

interface ConsoleState {
  /**
   * connecting: no snapshot yet. unauthorized: nobody is signed in (the browser is on its way to sign-in).
   * no-access / starting: signed in, but not let onto the floor, or the floor is still loading.
   */
  status: "connecting" | "ready" | "unauthorized" | DeniedKind;
  view: View | null;
  /** Teams in the viewer's span. */
  org: Team[];
  /** People for the dev "View as" selector; null when roles come from SSO. */
  people: PeopleDirectory | null;
  t: number;
  mode: "live" | "replay";
  feed: FeedKind;
  /** Simulator only: the floor carries real team and agent names. */
  realNames: boolean;
  /** The Genesys org on screen; null on the simulator and in a replay. */
  genesysOrg: OrgId | null;
  canSwitchFeed: boolean;
  /** Demo floor, presenter only: the name of the agent the cue keys move. */
  cueAgent: string | null;
  canCue: boolean;
  /** The signed-in person (real role), for the header. */
  me: { name: string; domainId: string; role: Role } | null;
  staleFor: number;
  /** The agents' clock: time in state is `agentT - stAt`. It stands still while the feed is silent. */
  agentT: number;
  /** Agents are the saved roster or still waiting for their first state: Offline may not be. */
  agentsLoading: boolean;
  replay: ReplayMeta | null;
  queue: Queue | null;
  rules: Rule[];
  /** The viewer's agents. An agent that did not change keeps the same object from tick to tick. */
  agents: AgentView[];
  /** Every queue's call counts. */
  queues: Record<string, QueueCounts>;
  /** Queue name to the ids of the viewer's agents in it. Kept from the last tick that carried it. */
  members: Record<string, number[]>;
  /** The uploaded queue-to-LOB mapping. Kept from the last tick that carried it. */
  queueMap: QueueMapRow[];
  /** Each of the viewer's agents' Team Lead and Manager, by uid. Kept from the last tick that carried it. */
  leads: Record<string, AgentLeads>;
  /** Admin only: agents on the floor with no supervisor. Kept from the last tick that carried it. */
  unsupervised: number;
  /** Admins: agents whose queues are in more than one LOB. */
  severalLobs: number;
  /** Who the console is viewed as, by name; null for Admin and Senior Leader. */
  viewerName: string | null;
  incidents: Incident[];
  /** Scoped ledger, newest first. */
  ledger: Instance[];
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

/** Run once the tab is on screen: now, or when the person comes back to it. */
function whenSeen(fn: () => void): void {
  if (document.visibilityState === "visible") return fn();
  const check = () => { if (document.visibilityState !== "visible") return; document.removeEventListener("visibilitychange", check); fn(); };
  document.addEventListener("visibilitychange", check);
}

export const useConsole = create<ConsoleState>((set, get) => ({
  status: "connecting", view: null, org: [], people: null, t: 0, mode: "live", feed: "gencloud", realNames: false, genesysOrg: null, canSwitchFeed: false, cueAgent: null, canCue: false, me: null, staleFor: 0, agentT: 0, agentsLoading: false, replay: null,
  queue: null, rules: [], agents: [], queues: {}, members: {}, leads: {}, unsupervised: 0, severalLobs: 0, viewerName: null, queueMap: [], incidents: [], ledger: [], toasts: [], nudge: null,
  toast(kind, title, body) {
    const id = ++toastSeq;
    set(s => ({ toasts: [...s.toasts, { id, kind, title, body }].slice(-MAX_TOASTS) }));
    // A toast raised behind the desktop alert is still there when the person opens the console.
    whenSeen(() => setTimeout(() => set(s => ({ toasts: s.toasts.filter(x => x.id !== id) })), TOAST_MS));
    void get;
  },
  setNudge(nudge) { set({ nudge }); },
}));

/** Merge changed and new instances into the newest-first ledger. */
function mergeLedger(old: Instance[], delta: Instance[]): Instance[] {
  if (!delta.length) return old;
  const changed = new Map(delta.map(r => [r.n, r]));
  const merged = old.map(r => { const c = changed.get(r.n); if (c) changed.delete(r.n); return c ?? r; });
  const fresh = [...changed.values()].sort((a, b) => b.n - a.n);
  return fresh.length ? [...fresh, ...merged] : merged;
}

function apply(msg: StreamMsg) {
  const { toast } = useConsole.getState();
  const init = msg.type === "init" ? (msg as InitMsg) : null;
  // A snapshot repeats the agent's unacknowledged nudge; a tick only carries new ones.
  // The dev bar's switches can mute nudges, floor toasts and desktop alerts (TODO(prod): see devSettings.ts).
  const nudge = devOn("nudges") ? msg.nudges.filter(e => !init || e.n !== shownNudge).at(-1) : undefined;
  if (nudge) shownNudge = nudge.n;
  useConsole.setState(s => ({
    status: "ready", t: msg.t, mode: msg.mode, staleFor: msg.staleFor, agentT: msg.agentT, agentsLoading: msg.agentsLoading ?? false, replay: msg.replay, queue: msg.queue,
    // Left out of a tick means unchanged.
    rules: msg.rules ?? s.rules, incidents: msg.incidents ?? s.incidents, org: msg.org ?? s.org, queues: msg.queues ?? s.queues,
    agents: msg.agents ?? mergeAgents(s.agents, msg.agentsChanged),
    members: msg.members ?? (init ? {} : s.members), leads: msg.leads ?? (init ? {} : s.leads), unsupervised: msg.unsupervised ?? (init || msg.leads ? 0 : s.unsupervised), severalLobs: msg.severalLobs ?? (init || msg.leads ? 0 : s.severalLobs), viewerName: msg.viewerName ?? null, queueMap: msg.queueMap ?? (init ? [] : s.queueMap),
    ...(init
      ? { view: init.view, people: init.people, feed: init.feed, realNames: init.realNames, genesysOrg: init.genesysOrg ?? null, canSwitchFeed: init.canSwitchFeed, cueAgent: init.cueAgent ?? null, canCue: init.canCue ?? false, me: init.me, ledger: msg.ledger }
      : { ledger: mergeLedger(s.ledger, msg.ledger) }),
    ...(nudge ? { nudge } : null),
  }));
  if (devOn("toasts")) for (const t of msg.toasts) toast(t.kind, t.title, t.body);
  // Every connect brings this browser's push subscription in line with the switch: one left over from a build
  // without the dev bar (where alerts are always on) would otherwise keep pushing after the switch is off.
  if (init) void (devOn("desktop") ? syncAlerts() : pauseAlerts()).catch(() => {});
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
  useConsole.setState({ status: kind });
  retry = setTimeout(() => void connect(), kind === "starting" ? STARTING_RETRY_MS : NO_ACCESS_RETRY_MS);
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

export function disconnect(): void {
  attempt++;
  if (retry) clearTimeout(retry);
  retry = null;
  source?.close();
  source = null;
}
