import type { Agent, AgentView, FloorChoice, Incident, InitMsg, Instance, QueueCounts, TickMsg, View } from "@/lib/types";
import type { OrgId } from "@/lib/orgs";
import type { OrgRole } from "@/lib/engine/identity";
import { toView } from "@/lib/agentTimes";
import { PERMS, inScope, leadersOf, peopleDirectory, scopeAgents, scopeIncidents, scopeLedger, scopeTeams, unsupervised, viewerName } from "@/lib/engine/scope";
import { queueMapRev, loadQueueMap } from "./queueMapStore";
import { SimFeed } from "@/lib/feed/SimFeed";
import type { Batch, Runtime } from "./runtime";
import { type Me, canViewAs } from "./session";
import { agentByUid, changedSince, incidentText, incidentsByAgent, incidentsPrint, ledgerAggs, ledgerByAgent } from "./tickShared";
import { LEDGER_WINDOW, type LedgerAgg, aggKey, emptyAgg } from "@/lib/ledgerAgg";
import { canCue, cueAgentName, isDemoPresenter } from "./demo";

/** What a subscriber already has: the ledger revision, the roster it got members from, and the mapping revision. */
export interface Since { rev: number; rosterRev: number; mapRev: number; ledgerEpoch: number }

/** What a subscriber has after receiving the engine's current state. */
export const sinceNow = (rt: Runtime): Since => ({ rev: rt.engine.S.rev, rosterRev: rt.engine.S.rosterRev, mapRev: queueMapRev(), ledgerEpoch: rt.engine.S.ledgerEpoch });

/** What one subscriber was last sent, so a tick can leave out what has not changed. One per stream connection. */
export interface Sent {
  /** Each agent's wire form as last sent, by id. */
  agents: Map<number, string>;
  rules?: string; org?: string;
  /** Each incident as last sent, as JSON, by number. */
  incidents?: Map<string, string>;
  /** The whole (unscoped) incident list as last seen: while it holds, this connection's incidents cannot have changed. */
  incidentsPrint?: string;
  /** Each call-out aggregate as last sent, as JSON, by key. */
  aggs?: Map<string, string>;
  /** Each queue's counts as last sent, as JSON, by queue name. Only kept for roles with the Console tab. */
  queueKeys?: Map<string, string>;
}
export const newSent = (): Sent => ({ agents: new Map() });

interface Wire { view: AgentView; key: string }
/** Each agent's wire form, worked out once per publish and shared by every subscriber. */
const wireCache = new WeakMap<Batch, Map<Agent, Wire>>();
const jsonCache = new WeakMap<Batch, { rules: string; queueJson?: Map<string, { text: string; counts: QueueCounts }> }>();

function wireOf(cache: Map<Agent, Wire>, a: Agent, t: number): Wire {
  let w = cache.get(a);
  if (!w) {
    const view = toView(a, t);
    w = { view, key: JSON.stringify(view) };
    cache.set(a, w);
  }
  return w;
}

/** The scoped agents for this subscriber: all of them, or only those that changed since `sent`. */
function agentDelta(agents: Agent[], t: number, batch: Batch, sent: Sent | undefined, full: boolean): Pick<TickMsg, "agents" | "agentsChanged"> {
  let cache = wireCache.get(batch);
  if (!cache) wireCache.set(batch, (cache = new Map()));
  const wires = agents.map(a => wireOf(cache, a, t));
  const record = (w: Wire) => sent?.agents.set(w.view.id, w.key);
  // The span changed (a roster reload, a different set of people): start over with the whole list.
  if (!sent || full || sent.agents.size !== wires.length || wires.some(w => !sent.agents.has(w.view.id))) {
    sent?.agents.clear();
    wires.forEach(record);
    return { agents: wires.map(w => w.view) };
  }
  const changed: AgentView[] = [];
  for (const w of wires) {
    if (sent.agents.get(w.view.id) !== w.key) {
      changed.push(w.view);
      record(w);
    }
  }
  return changed.length ? { agentsChanged: changed } : {};
}

/** The newest `max` call-outs in the viewer's span, newest first. */
function newestScoped(S: Runtime["engine"]["S"], view: View, max: number): Instance[] {
  const out: Instance[] = [];
  for (const r of S.ledger) {
    if (!inScope(S, view, r)) continue;
    out.push(r);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The call-outs part of a message. On a snapshot, a roster reload or a new ledger epoch (call-outs left it): the
 * newest LEDGER_WINDOW call-outs in the span and every aggregate in it, which the browser takes in place of what it
 * had. Otherwise only the call-outs changed since the subscriber's revision (at most LEDGER_WINDOW, newest) and the
 * aggregates they changed; an aggregate left with no call-outs goes as an empty one.
 */
function ledgerPart(S: Runtime["engine"]["S"], view: View, since: Since | null, batch: Batch, sent: Sent | undefined, reload: boolean): Pick<TickMsg, "ledger" | "ledgerAgg" | "ledgerAggChanged"> {
  const isAgent = view.role === "agent";
  // The ledger changed since this stream's revision, shared by every stream: the counts take only those call-outs.
  const aggs = ledgerAggs(S, since ? { from: since.rev, changed: changedSince(S, batch, since.rev) } : undefined);
  const aggInScope = (a: LedgerAgg) => inScope(S, view, { agentId: a.agentId, isFloor: a.agentId === null });
  if (!since || reload || since.ledgerEpoch !== S.ledgerEpoch) {
    const own = isAgent && view.who ? aggs.get(view.who) : undefined;
    const ledgerAgg = isAgent ? (own ? [own] : []) : [...aggs.values()].filter(aggInScope);
    if (sent) sent.aggs = new Map(ledgerAgg.map(a => [a.key, JSON.stringify(a)]));
    return { ledger: newestScoped(S, view, LEDGER_WINDOW), ledgerAgg };
  }
  // Only what changed since the subscriber's revision is scoped.
  const changed = isAgent ? (view.who ? ledgerByAgent(S, batch, since.rev).get(view.who) ?? [] : []) : scopeLedger(S, view, changedSince(S, batch, since.rev));
  if (!changed.length) return { ledger: changed };
  let ledgerAggChanged: LedgerAgg[] | undefined;
  for (const key of new Set(changed.map(aggKey))) {
    const a = aggs.get(key) ?? emptyAgg(key);
    const text = JSON.stringify(a);
    if (sent?.aggs?.get(key) === text) continue;
    sent?.aggs?.set(key, text);
    (ledgerAggChanged ??= []).push(a);
  }
  // An "acknowledge all" can change thousands of old call-outs at once: the browser keeps only the newest anyway.
  const ledger = changed.length > LEDGER_WINDOW ? [...changed].sort((a, b) => b.n - a.n).slice(0, LEDGER_WINDOW) : changed;
  return { ledger, ...(ledgerAggChanged && { ledgerAggChanged }) };
}

/**
 * The incidents part of a message: `list` is the viewer's whole span, newest first. A snapshot sends all of it; after
 * that only what changed or is new, because unfinished incidents stay for days and the whole list on every change is
 * megabytes per second. The browser puts new ones on top, so when one left the span, or an older one joined it, it
 * gets the whole list again.
 */
function incidentsPart(list: Incident[], batch: Batch, sent: Sent | undefined, snapshot: boolean): Pick<TickMsg, "incidents" | "incidentsChanged"> {
  if (!sent) return { incidents: list };
  const had = snapshot ? undefined : sent.incidents;
  const changed: Incident[] = [];
  let known = 0, inPlace = true;
  if (had) {
    for (const i of list) {
      const before = had.get(i.inc);
      if (before === undefined) { if (known) inPlace = false; } else known++;
      if (before !== incidentText(batch, i)) changed.push(i);
    }
  }
  if (!had || !inPlace || known !== had.size) {
    sent.incidents = new Map(list.map(i => [i.inc, incidentText(batch, i)]));
    return { incidents: list };
  }
  for (const i of changed) had.set(i.inc, incidentText(batch, i));
  return changed.length ? { incidentsChanged: changed } : {};
}

/**
 * Everything one viewer is allowed to see, scoped server-side. `since` limits the ledger to
 * instances changed after its revision, and leaves out the membership and mapping it already
 * has (null sends the whole scoped ledger, membership and mapping). With `sent`, agents,
 * incidents, rules, org and queue counts are sent only when they differ from what it records.
 */
export function tickMsg(rt: Runtime, view: View, since: Since | null, batch: Batch, sent?: Sent): TickMsg {
  const S = rt.engine.S;
  const replay = S.mode === "replay";
  const leader = view.role !== "agent";
  // On the demo floor the presenter sees the cue agent's nudges, and only the cue agent's call-outs pop up as toasts.
  const presenter = isDemoPresenter(rt, PERMS[view.role]);
  const cued = (agentId: string | null | undefined) => presenter && !!agentId && isDemoPresenter(rt, PERMS[view.role], { agentId });
  const reload = !since || since.rosterRev !== S.rosterRev;
  const isAgent = view.role === "agent";
  // An agent reads its own row and entries by index on a tick; a snapshot (a fresh batch per connection) looks it up directly rather than index the whole floor.
  const me = isAgent && view.who ? (since ? agentByUid(S, batch).get(view.who) : S.agents.find(a => a.uid === view.who)) : undefined;
  const agents = isAgent ? (me ? [me] : []) : scopeAgents(S, view);
  let json = jsonCache.get(batch);
  if (!json) jsonCache.set(batch, (json = { rules: JSON.stringify(S.rules) }));
  /** The value when this subscriber does not have it yet, else undefined. */
  const ifChanged = <T,>(field: "rules" | "org", value: T, text = JSON.stringify(value)): T | undefined => {
    if (sent && since && sent[field] === text) return undefined;
    if (sent) sent[field] = text;
    return value;
  };
  let members: Record<string, number[]> | undefined;
  let leads: TickMsg["leads"];
  let noSupervisor: number | undefined, manyLobs: number | undefined;
  if (reload) {
    const mine = new Set(agents.map(a => a.id));
    members = Object.fromEntries(Object.entries(S.members ?? {}).map(([q, ids]) => [q, ids.filter(id => mine.has(id))]));
    if (PERMS[view.role].mapping) { noSupervisor = unsupervised(S).length; manyLobs = S.severalLobs.length; }
    leads = Object.fromEntries(agents.map(a => { const l = leadersOf(S.people, a.uid); return [a.uid, { tl: l.tl?.name ?? null, mgr: l.mgr?.name ?? null }]; }));
  }
  // Queue numbers are for the Console tab: other roles never read them. Leaders get them all on a snapshot or a roster reload, then only the queues that changed.
  let queues: TickMsg["queues"], queuesChanged: TickMsg["queuesChanged"];
  if (PERMS[view.role].tabs.includes("console")) {
    if (!sent) queues = S.queues ?? {};
    else {
      const queueJson = (json.queueJson ??= new Map(Object.entries(S.queues ?? {}).map(([q, counts]) => [q, { text: JSON.stringify(counts), counts }])));
      // A queue that left S.queues (the feed replaces the whole set) cannot be signalled by a delta: send everything again.
      const gone = !!sent.queueKeys && [...sent.queueKeys.keys()].some(q => !queueJson.has(q));
      if (reload || !sent.queueKeys || gone) {
        sent.queueKeys = new Map([...queueJson].map(([q, e]) => [q, e.text]));
        queues = S.queues ?? {};
      } else {
        const keys = sent.queueKeys;
        for (const [q, { text, counts }] of queueJson) {
          if (keys.get(q) === text) continue;
          keys.set(q, text);
          (queuesChanged ??= {})[q] = counts;
        }
      }
    }
  }
  // Teams change only with the roster. Incidents are scoped again only when the whole list changed or the roster did (a span can move).
  const org = sent && since && !reload && sent.org !== undefined ? undefined : ifChanged("org", scopeTeams(S, view));
  let incidents: Pick<TickMsg, "incidents" | "incidentsChanged"> = {};
  // A snapshot skips the whole-list fingerprint (it would be rebuilt per connection); the first tick after it re-scopes once.
  const print = since ? incidentsPrint(S, batch) : undefined;
  if (!sent || !since || reload || sent.incidentsPrint !== print) incidents = incidentsPart(since && isAgent && view.who ? incidentsByAgent(S, batch).get(view.who) ?? [] : scopeIncidents(S, view, S.incidents), batch, sent, !since);
  if (sent) sent.incidentsPrint = print;
  const { ledger, ledgerAgg, ledgerAggChanged } = ledgerPart(S, view, since, batch, sent, reload);
  return {
    type: "tick", t: S.t, agentT: S.agentT, mode: S.mode, staleFor: S.staleFor, agentsLoading: S.agentsLoading, replay: S.replay, queue: S.queue,
    rules: ifChanged("rules", S.rules, json.rules),
    org,
    ...agentDelta(agents, S.agentT, batch, sent, reload),
    ...incidents,
    ledger, ledgerAgg, ledgerAggChanged,
    queues, queuesChanged, members, leads, unsupervised: noSupervisor, severalLobs: manyLobs, viewerName: viewerName(view, S),
    queueMap: !since || since.mapRev !== queueMapRev() ? loadQueueMap() : undefined,
    // Call-out toasts go to the leaders whose span they are in; feed notices go to everyone.
    // A replay only announces its own progress.
    toasts: batch.toasts
      .filter(e => (replay ? e.kind === "info" : !e.instance || (leader && inScope(S, view, e.instance) && (!presenter || cued(e.instance.agentId)))))
      .map(({ kind, title, body, instance }) => ({ kind, title, body, n: instance?.n, team: instance && !instance.isFloor ? instance.team : undefined })),
    // A nudge is private: it goes to the agent it is about and to nobody else.
    nudges: replay ? [] : presenter ? batch.nudges.filter(n => cued(n.agentId)) : leader ? [] : batch.nudges.filter(n => n.agentId === view.who),
  };
}

/** True for a simulation that carries real team and agent names. */
export const usesRealNames = (rt: Runtime): boolean => rt.feed instanceof SimFeed && rt.feed.seed.real;

/** Who is signed in (their real role, and whether a developer) and the "View as" directory, which only a developer is sent. */
export function initIdentity(S: Parameters<typeof peopleDirectory>[0], me: Me, viewAs: boolean): Pick<InitMsg, "me" | "people"> {
  return { me: { name: me.name, domainId: me.domainId, role: me.role, dev: viewAs }, people: viewAs ? peopleDirectory(S) : null };
}

/** The floor part of a snapshot. */
export type FloorInfo = Pick<InitMsg, "floor" | "orgs" | "canPrivateFloors">;

/**
 * What a connection is told about floors: the one it views, the person's orgs (their role on each, and whether the
 * org has a Genesys token: `connected`), and whether they may open a private floor (`dev`: they are in rtmdevs).
 */
export function floorInfo(floor: FloorChoice, orgs: OrgRole[], dev: boolean, connected: OrgId[]): FloorInfo {
  return { floor, orgs: orgs.map(({ org, role }) => ({ org, role, connected: connected.includes(org) })), canPrivateFloors: dev };
}

/**
 * What only the first message carries: who the person is, what they view, and their floors. Ticks never update it, so
 * an open stream is ended when it differs at a re-check.
 */
export function initFixed(rt: Runtime, view: View, me: Me, floor: FloorInfo): Omit<InitMsg, Exclude<keyof TickMsg, "type">> {
  const viewAs = canViewAs(me);
  const cue = canCue(rt, PERMS[view.role], viewAs);
  return {
    type: "init", view, ...initIdentity(rt.engine.S, me, viewAs),
    feed: rt.feed.kind, realNames: usesRealNames(rt), genesysOrg: rt.genesysOrg ?? null, ...floor,
    cueAgent: cue ? cueAgentName(rt) : null, canCue: cue,
  };
}

/** The first message on a connection. `sent` starts recording what the connection has from here. */
export function initMsg(rt: Runtime, view: View, me: Me, floor: FloorInfo, sent?: Sent): InitMsg {
  // A nudge that arrived while the agent's console was closed (they may have come from the desktop alert).
  const waiting = view.role === "agent" && view.who ? rt.pendingNudge(view.who) : null;
  return {
    ...tickMsg(rt, view, null, { toasts: [], nudges: waiting ? [waiting] : [] }, sent),
    ...initFixed(rt, view, me, floor),
  };
}
