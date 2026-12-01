import type { FloorChoice, NudgeEvent, Rule, ToastEvent } from "@/lib/types";
import type { ReplayEvent } from "@/lib/csv/parse";
import { type Engine, type EngineOptions, createEngine } from "@/lib/engine/engine";
import type { Floor } from "@/lib/engine/scope";
import { type IncidentCounter, type IncidentSeq, incidentCounter } from "@/lib/engine/escalation";
import type { Recorder } from "@/lib/engine/record";
import { defaultRules } from "@/lib/engine/rules";
import type { FeedSource } from "@/lib/feed/FeedSource";
import { CsvReplayFeed, REPLAY_SPEED, type ReplayExtras } from "@/lib/feed/CsvReplayFeed";
import { type GencloudConfig, GencloudFeed } from "@/lib/feed/GencloudFeed";
import { type SimSeed, SimFeed, seedFromRoster, simulateReplies } from "@/lib/feed/SimFeed";
import { pushBatch } from "./push";
import { loadRoster, savePeople, saveRoster } from "./rosterCache";
import { fileManagerCache } from "./cgsManagerCache";
import { cgsManagerLookup } from "@/lib/directory/cgsManagers";
import { loadQueueMap, queueMapRev } from "./queueMapStore";
import type { QueueMapRow } from "@/lib/import/queueMap";
import { genesysToken } from "./tokenStore";
import { ORGS, type OrgId, isOrgId, orgOf, queueMapFor, queueNamesFor } from "@/lib/orgs";
import { notifySessionFloor } from "./floor";
import { demoSeed } from "@/lib/feed/demoSeed";
import { type DemoState, SHIFT_START, WARM_SECONDS as DEMO_WARM_SECONDS, pickCueAgent, warmInChunks } from "./demo";
import { floorDate, floorMidnight, floorSeconds } from "@/lib/floorTime";
import { recordingEvents } from "@/lib/feed/recordingEvents";
import { env } from "@/lib/env";
import { bootIncidentSeq, bootLastInstance, bootRules, store, takeBootFloor } from "./store";

// Server-side home of the rules engine. Every org with a Genesys token has its own live runtime,
// started at boot one after another; a CSV replay, and an Admin's simulator or demo floor, get their
// own runtime per session so they never disturb the live feeds.
// State is in memory, so this needs a single long-lived Node process (not serverless).

/** Notifications raised since the last publish. */
export interface Batch { toasts: ToastEvent[]; nudges: NudgeEvent[] }
type Listener = (batch: Batch) => void;

export interface Runtime {
  readonly kind: "live" | "replay";
  readonly engine: Engine;
  readonly feed: FeedSource;
  subscribe(fn: Listener): () => void;
  /** Push the current state to every subscriber now (call after a mutation). */
  publish(): void;
  /** The agent's latest nudge while it is still unacknowledged: shown again when they open the console. */
  /** The agent's (by uid) last nudge, while its call-out is still open. */
  pendingNudge(agentId: string): NudgeEvent | null;
  /** The nudge instance `n` raised, as the agent saw it, while it is open; undefined after a restart, or for a call-out that nudged nobody. */
  nudgeOf(n: number): NudgeEvent | undefined;
  /** Drop the feed's connection and open a fresh one. The engine's floor, ledger and strikes are kept. */
  restartFeed(): void;
  /** The Genesys org a Gencloud floor watches. */
  readonly genesysOrg?: OrgId;
  stop(): void;
}

const WARM_SECONDS = 900;

/** The queue map a floor places agents and queues by: an org's rows, or every row for the simulator and replays. */
function mappingFor(org?: OrgId): NonNullable<EngineOptions["mapping"]> {
  let memo: { rev: number; rows: QueueMapRow[] } = { rev: -1, rows: [] };
  return () => {
    const rev = queueMapRev();
    if (rev !== memo.rev) memo = { rev, rows: org ? queueMapFor(loadQueueMap(), org) : loadQueueMap() };
    return memo;
  };
}
const MAX_REPLAYS = 8;
/** Private simulator and demo floors kept at once, across every session; past this the oldest is stopped. */
const MAX_PRIVATE_FLOORS = 4;
/** How long an org's start may take before the next org starts anyway. */
const ROSTER_TIMEOUT_MS = 180_000;

function createRuntime(kind: Runtime["kind"], rules: Rule[], speed: number, engineOpts: Omit<EngineOptions, "rules">, makeFeed: (engine: Engine) => FeedSource, prepare: (engine: Engine, feed: FeedSource) => void, afterTick?: (engine: Engine) => void, paused?: () => boolean): Runtime {
  const listeners = new Set<Listener>();
  const lastNudge = new Map<string, NudgeEvent>();
  // Every nudge still open, by instance: an agent can have several, and the desktop app shows each one.
  const nudges = new Map<number, NudgeEvent>();
  let sincePrune = 0;
  let batch: Batch = { toasts: [], nudges: [] };
  const engine = createEngine({ toast: e => batch.toasts.push(e), nudge: e => batch.nudges.push(e) }, { rules, ...engineOpts });
  const feed = makeFeed(engine);
  prepare(engine, feed);
  let unsubscribe = feed.subscribe(engine.ingest);

  const publish = () => {
    const out = batch;
    batch = { toasts: [], nudges: [] };
    for (const e of out.nudges) { lastNudge.set(e.agentId, e); nudges.set(e.n, e); }
    // Once a minute, forget the nudges whose call-outs were acknowledged.
    if (nudges.size && ++sincePrune >= 60) {
      sincePrune = 0;
      const open = new Set(engine.S.ledger.filter(r => r.status === "open").map(r => r.n));
      for (const n of nudges.keys()) if (!open.has(n)) nudges.delete(n);
    }
    for (const fn of listeners) fn(out);
  };
  const step = () => {
    if (paused?.()) return;
    for (let i = 0; i < speed; i++) { feed.tick?.(engine.S.t + 1); engine.tick(); afterTick?.(engine); }
    publish();
    if (engine.S.replay?.done) clearInterval(timer);
  };
  const timer = setInterval(step, 1000);
  timer.unref?.();

  return {
    kind, engine, feed, publish,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    pendingNudge(agentId) {
      const e = lastNudge.get(agentId);
      return e && engine.S.ledger.some(r => r.n === e.n && r.agentId === agentId && r.status === "open") ? e : null;
    },
    nudgeOf: n => nudges.get(n),
    restartFeed() { unsubscribe(); unsubscribe = feed.subscribe(engine.ingest); },
    stop() { clearInterval(timer); unsubscribe(); listeners.clear(); },
  };
}

/** Keeps the org's real roster on disk, so its floor starts from it next time and the simulator can use its names. */
const remembering = (feed: FeedSource, org: OrgId): FeedSource => ({
  kind: feed.kind,
  subscribe: h => feed.subscribe({
    ...h,
    onRoster(r) { saveRoster(r, org); h.onRoster(r); },
    onPeople(p) { savePeople(p, org); h.onPeople?.(p); },
  }),
});

// On globalThis, so the boot bundle (instrumentation) and the route bundles share it.
const gd = globalThis as typeof globalThis & { __rtmCgsDirectory?: GencloudConfig["directory"] | null };
/**
 * The CGS directory, set up once per process: one cache and one request pace for every org's feed, whichever
 * bundle started it. Undefined without CGS_AUTH_API_KEY.
 */
function cgsDirectory(): GencloudConfig["directory"] {
  if (gd.__rtmCgsDirectory === undefined) {
    const apiKey = env().CGS_AUTH_API_KEY;
    const cache = apiKey ? fileManagerCache() : null;
    gd.__rtmCgsDirectory = apiKey && cache
      ? { managerOf: cgsManagerLookup({ baseUrl: env().CGS_AUTH_BASE_URL, apiKey, cache, warn: m => console.warn(m) }), done: () => cache.flush() }
      : null;
  }
  return gd.__rtmCgsDirectory ?? undefined;
}

/** Where an org's API is. GENCLOUD_API_BASE can still move Commercial's. */
export const orgApiBase = (org: OrgId): string => (org === "commercial" && env().GENCLOUD_API_BASE) || orgOf(org).apiBase;

/**
 * How an org's live feed reaches Genesys. The token check on /admin/token uses it too. The saved
 * view (RTM_VIEW_CONFIG_ID) is a Commercial view, the fallback while its queue map is empty.
 */
export const gencloudConfig = (org: OrgId): GencloudConfig => ({
  apiBase: orgApiBase(org), getToken: () => genesysToken(org),
  viewConfigId: org === "commercial" ? env().RTM_VIEW_CONFIG_ID : "",
  getQueueNames: () => queueNamesFor(loadQueueMap(), org),
  clientId: env().GENCLOUD_CLIENT_ID, clientSecret: env().GENCLOUD_CLIENT_SECRET,
  directory: cgsDirectory(),
});

/** Keeps a Genesys floor's call-outs, incidents, strikes and shifts in the store. `day` is the floor date they belong to. */
function recorderFor(org: OrgId, day: () => string): Recorder {
  return {
    fired: (rec, x) => store().instanceFired(org, day(), rec, { ...x, at: new Date() }),
    acked: (recs, by, via) => store().instancesAcked(recs.map(r => r.n), by, via, new Date()),
    commented: r => store().instanceCommented(r.n, r.cmt ?? "", new Date()),
    incidentMoved: (i, action, by) => store().incidentMoved(i, action, by, new Date()),
    floorFired: keys => store().floorFiredChanged(org, day(), keys),
  };
}

function createGencloud(rules: Rule[], org: OrgId, incidents: IncidentCounter, ids: { n: number }): Runtime {
  // The shift clock reads the floor's time (US Eastern), not the server's.
  const t = floorSeconds(new Date());
  let day = floorDate(new Date());
  // At midnight Eastern a new day starts: strikes and the day's counters go back to zero; call-outs and incidents stay.
  const rollover = (engine: Engine) => {
    const now = new Date();
    const today = floorDate(now);
    if (today !== day) { day = today; engine.newDay(floorSeconds(now)); store().shiftStarted(org, day); store().eventsCleared(floorMidnight(now)); }
  };
  const record = recorderFor(org, () => day);
  const rt = createRuntime("live", rules, 1, { incidents, ids, record, mapping: mappingFor(org) }, () => recordingEvents(remembering(new GencloudFeed(gencloudConfig(org)), org), org, e => store().eventsReceived(e)), engine => {
    engine.reset({ t });
    // After a restart, carry on from what was saved: call-outs, incidents, today's strikes and the rules in breach.
    const saved = takeBootFloor(org);
    if (saved) engine.restore(saved, day);
    store().shiftStarted(org, day);
    // Events left from an earlier day (the app was down at midnight) go first.
    store().eventsCleared(floorMidnight(new Date()));
    // Loading the roster takes minutes for hundreds of queues: start from the one saved last
    // time, everyone Offline until their state arrives. The feed marks the floor as loading.
    // A file saved before agents had Genesys IDs is skipped: the live roster replaces it.
    const roster = loadRoster(org);
    if (roster && roster.agents.every(a => a.uid)) {
      engine.ingest.onRoster({ org: roster.org, agents: roster.agents.map(a => ({ ...a, uid: a.uid!, state: "off" })), members: roster.members, people: roster.people });
    }
  }, rollover);
  return { ...rt, genesysOrg: org };
}

function createSim(rules: Rule[], seed: SimSeed | undefined): Runtime {
  const rt = createRuntime("live", rules, 1, { deriveAdh: true, mapping: mappingFor() },
    engine => new SimFeed({ thr: engine.thr, strikes: (uid, id) => engine.S.agents.find(a => a.uid === uid)?.strikes[id] ?? 0 }, Math.random, seed),
    engine => engine.reset({ t: 8 * 3600 }), // 08:00 shift start
    engine => simulateReplies(engine.S, engine.comment),
  );
  warm(rt);
  return rt;
}

/** Simulator only: start mid-shift so dashboards carry history on first paint. */
function warm({ engine, feed }: Runtime) {
  const S = engine.S;
  S.quiet = true;
  for (let i = 0; i < WARM_SECONDS; i++) {
    const seen = S.seq;
    feed.tick?.(S.t + 1);
    engine.tick();
    simulateReplies(S, engine.comment);
    // Leaders acknowledged most of the earlier call-outs.
    for (const r of S.ledger) {
      if (r.n <= seen) break;
      if (Math.random() < 0.6) { r.status = "acked"; r.ackT = r.t + 8 + Math.floor(Math.random() * 70); }
    }
  }
  S.quiet = false;
  engine.rearm();
  (feed as SimFeed).outageAt = S.t + 240;
}

/** The demo floor: the real structure with invented people, and the presenter's cue agent. */
export type DemoRuntime = Runtime & { demo: DemoState };

/**
 * The demo floor (docs/superpowers/specs/2026-11-19-demo-mode-design.md): every cached org's structure
 * under invented names, warmed to about three hours into a shift in the background. Its rules are a
 * copy, nothing it does is saved, and it sends no desktop alerts. `warmed` is told once the warm-up is done.
 */
function createDemo(rules: Rule[], warmed: () => void): DemoRuntime {
  const seed = demoSeed(ORGS.flatMap(o => loadRoster(o.id) ?? [])) ?? undefined;
  const demo: DemoState = { cueAgent: null, warming: true };
  let stopped = false;
  const rt = createRuntime("live", structuredClone(rules), 1, { deriveAdh: true, mapping: mappingFor() },
    engine => new SimFeed({ thr: engine.thr, strikes: (uid, id) => engine.S.agents.find(a => a.uid === uid)?.strikes[id] ?? 0 }, Math.random, seed, { kind: "demo" }),
    engine => engine.reset({ t: SHIFT_START }),
    engine => simulateReplies(engine.S, engine.comment),
    () => demo.warming,
  );
  void warmInChunks(rt, DEMO_WARM_SECONDS, () => stopped)
    .catch(err => console.error("Demo floor warm-up failed:", err))
    .finally(() => {
      demo.warming = false;
      demo.cueAgent = pickCueAgent(rt.engine.S);
      rt.engine.S.rev++;
      // Its session's open streams get a fresh snapshot of the warmed floor.
      if (!stopped) warmed();
    });
  return { ...rt, demo, stop() { stopped = true; rt.stop(); } };
}

interface Registry {
  rules: Rule[];
  /** Each connected org's floor, from its start on: it runs until the process stops. */
  orgs: Partial<Record<OrgId, Runtime>>;
  replays: Map<string, Runtime>;
  /** Each session's own simulator and demo floor, by `${sid}:${kind}`, oldest first. */
  privates: Map<string, Runtime>;
  /** The last incident number handed out, and its year. One counter for every org's floor, so numbers never repeat. */
  incidentSeq: IncidentSeq;
  /** The last call-out number the Genesys floors handed out: the saved call-outs' IDs, so one counter for every org. */
  instanceSeq: { n: number };
}
const g = globalThis as typeof globalThis & { __rtmRegistry?: Registry };
const registry: Registry = (g.__rtmRegistry ??= {
  // The rules the store loaded at start-up; the defaults outside a server (unit tests).
  rules: bootRules() ?? defaultRules(),
  // Both counters carry on from the database after a restart.
  orgs: {}, replays: new Map(), privates: new Map(), incidentSeq: { ...(bootIncidentSeq() ?? { year: 0, n: 0 }) }, instanceSeq: { n: bootLastInstance() },
});
// A registry from before there were several orgs (a dev reload) gets the new fields.
registry.orgs ??= {};
registry.privates ??= new Map();
// A registry from before numbers carried their year (a dev reload) held a plain count.
if (typeof registry.incidentSeq !== "object" || registry.incidentSeq === null) registry.incidentSeq = { year: 0, n: 0 };
registry.instanceSeq ??= { n: bootLastInstance() };
const sharedIncidents: IncidentCounter = incidentCounter(registry.incidentSeq);

/** How each kind of runtime is built. Tests swap in fakes (__setRuntimeFactoryForTests); nothing else changes them. */
interface Factories {
  gencloud(org: OrgId): Runtime;
  /** `seedOrg`: the org whose real names the simulator carries; without one, the sample names. */
  sim(seedOrg?: OrgId): Runtime;
  /** `warmed` is told once the demo has warmed up. */
  demo(warmed: () => void): DemoRuntime;
}
const realFactories: Factories = {
  gencloud: org => createGencloud(registry.rules, org, sharedIncidents, registry.instanceSeq),
  // The simulator and the demo floor number their call-outs and incidents themselves, never with the Genesys floors' counters.
  sim: seedOrg => createSim(registry.rules, seedOrg && realSeed(seedOrg)),
  demo: warmed => createDemo(registry.rules, warmed),
};
let factories: Factories = realFactories;

/**
 * Tests only: build runtimes with `f` (null puts the real ones back). Every org floor, private floor and replay
 * running is stopped and forgotten first, so each test starts from none.
 */
export function __setRuntimeFactoryForTests(f: Partial<Factories> | null): void {
  if (!process.env.VITEST) throw new Error("__setRuntimeFactoryForTests is for tests only.");
  for (const rt of Object.values(registry.orgs)) rt?.stop();
  for (const rt of registry.privates.values()) rt.stop();
  for (const rt of registry.replays.values()) rt.stop();
  registry.orgs = {};
  registry.privates.clear();
  registry.replays.clear();
  factories = f ? { ...realFactories, ...f } : realFactories;
}

/** Real names for the simulator: from the org's running floor, else from the roster it last delivered; else none (the sample). */
function realSeed(org: OrgId): SimSeed | undefined {
  const floor = registry.orgs[org]?.engine.S;
  return (floor && seedFromRoster(floor)) ?? seedFromRoster(loadRoster(org)) ?? undefined;
}

/** The orgs with a Genesys token (pasted on /admin/token, or its env variable), in ORGS order. Only these are started. */
export const connectedOrgs = (): OrgId[] => ORGS.map(o => o.id).filter(org => !!genesysToken(org));

/** An org's running floor, if it has started. */
export const orgRuntime = (org: OrgId): Runtime | undefined => registry.orgs[org];

/** Every org runtime that is running, in ORGS order: what the desktop app and the admin tools read (never a private floor). */
export const runningOrgRuntimes = (): Runtime[] => ORGS.map(o => registry.orgs[o.id]).filter((rt): rt is Runtime => !!rt);

/** Each connected org's engine state, or null while its floor has not started. */
export const orgFloors = (): { org: OrgId; floor: Floor | null }[] => connectedOrgs().map(org => ({ org, floor: registry.orgs[org]?.engine.S ?? null }));

/**
 * Start an org's Gencloud floor, or return it when it is already running; once started it runs until the process
 * stops. Desktop alerts reach people who have no stream open (browser minimized or closed): every org floor sends
 * them, logged, whichever floor anyone is looking at.
 */
export function startOrg(org: OrgId): Runtime {
  const running = registry.orgs[org];
  if (running) return running;
  const rt = (registry.orgs[org] = factories.gencloud(org));
  rt.subscribe(batch => pushBatch(rt.engine.S, batch, true));
  return rt;
}

/**
 * Resolves once the floor has a roster newer than the one it started with (its reset and the roster saved last
 * time both count as the start), or after `timeoutMs`.
 */
function rosterOrTimeout(rt: Runtime, timeoutMs: number): Promise<void> {
  const from = rt.engine.S.rosterRev;
  return new Promise(resolve => {
    const done = () => { clearInterval(poll); clearTimeout(timeout); resolve(); };
    const poll = setInterval(() => { if (rt.engine.S.rosterRev > from) done(); }, 1000);
    const timeout = setTimeout(done, timeoutMs);
    poll.unref?.();
    timeout.unref?.();
  });
}

/**
 * Start every connected org's floor, one at a time: the next once the previous has loaded its roster, or after
 * `rosterTimeoutMs` if it never does, so the paced start-up requests of several orgs never stack.
 */
export async function startConnectedOrgs({ rosterTimeoutMs = ROSTER_TIMEOUT_MS }: { rosterTimeoutMs?: number } = {}): Promise<void> {
  const orgs = connectedOrgs();
  for (const [i, org] of orgs.entries()) {
    const wasRunning = !!registry.orgs[org];
    let rt: Runtime;
    // One org that cannot start (a bad setting, a broken saved floor) leaves the others running.
    try { rt = startOrg(org); } catch (err) {
      console.error(`Could not start the ${org} floor:`, err instanceof Error ? err.message : String(err));
      continue;
    }
    if (!wasRunning && i < orgs.length - 1) await rosterOrTimeout(rt, rosterTimeoutMs);
  }
}

const privateKey = (sid: string, kind: "sim" | "demo") => `${sid}:${kind}`;

const sidOf = (key: string) => key.slice(0, key.lastIndexOf(":"));

/**
 * A session's own simulator or demo floor: created on first use, then reused. At most MAX_PRIVATE_FLOORS run
 * across the server; past that the oldest is stopped, and its session's streams end so they reconnect onto the
 * session's default org. It sends no desktop alerts and saves nothing. A new simulator carries the real names of
 * `seedOrg` (the org the session was viewing), else the sample names; it never reads another session's floor.
 */
export function privateFloor(sid: string, kind: "sim" | "demo", seedOrg?: OrgId): Runtime {
  const key = privateKey(sid, kind);
  const running = registry.privates.get(key);
  if (running) return running;
  while (registry.privates.size >= MAX_PRIVATE_FLOORS) {
    const [oldest, rt] = registry.privates.entries().next().value!;
    rt.stop();
    registry.privates.delete(oldest);
    notifySessionFloor(sidOf(oldest));
  }
  const rt = kind === "sim" ? factories.sim(seedOrg) : factories.demo(() => notifySessionFloor(sid));
  registry.privates.set(key, rt);
  return rt;
}

export const hasPrivateFloor = (sid: string, kind: "sim" | "demo"): boolean => registry.privates.has(privateKey(sid, kind));

/** Stop one of a session's private floors, if it runs. */
export function dropPrivateFloor(sid: string, kind: "sim" | "demo"): void {
  const key = privateKey(sid, kind);
  registry.privates.get(key)?.stop();
  registry.privates.delete(key);
}

/** Stop a session's simulator and demo floor (sign-out, session end, choosing an org). Its streams reconnect if one ran. */
export function dropPrivateFloors(sid: string): void {
  const ran = (["sim", "demo"] as const).filter(kind => hasPrivateFloor(sid, kind));
  for (const kind of ran) dropPrivateFloor(sid, kind);
  if (ran.length) notifySessionFloor(sid);
}

/** Stop the private floors of every session that has ended (the five-minute purge): `alive` says whether a session still exists. */
export async function sweepPrivateFloors(alive: (sid: string) => Promise<boolean>): Promise<void> {
  const sids = new Set([...registry.privates.keys()].map(sidOf));
  for (const sid of sids) if (!(await alive(sid))) dropPrivateFloors(sid);
}

/**
 * The runtime a session sees for the floor it chose: its replay while one runs, else its own simulator or demo
 * floor when it chose one and it exists, else the org's running floor; null when none of these is running.
 */
export function runtimeForFloor(sid: string, floor: FloorChoice): Runtime | null {
  const replay = registry.replays.get(sid);
  if (replay) return replay;
  if (floor === "sim" || floor === "demo") return registry.privates.get(privateKey(sid, floor)) ?? null;
  return isOrgId(floor) ? registry.orgs[floor] ?? null : null;
}

/**
 * Reconnect an org's Gencloud feed after its token was replaced, or every running org's after the
 * queue map changed. An org that is not running picks the change up when it starts.
 */
export function restartGencloud(org?: OrgId): void {
  for (const [id, rt] of Object.entries(registry.orgs)) if (!org || id === org) rt?.restartFeed();
}

/** Start replaying an export for this session, through the same rule configuration as the live floor. */
export function startReplay(sid: string, events: ReplayEvent[], extras: ReplayExtras = {}): Runtime {
  exitReplay(sid);
  if (registry.replays.size >= MAX_REPLAYS) exitReplay(registry.replays.keys().next().value!);
  const rt = createRuntime("replay", registry.rules, REPLAY_SPEED, { deriveAdh: true, mapping: mappingFor() }, () => new CsvReplayFeed(events, extras), (engine, feed) => {
    const csv = feed as CsvReplayFeed;
    engine.reset({ t: csv.startT, mode: "replay", replay: csv.meta });
  });
  registry.replays.set(sid, rt);
  return rt;
}

export function exitReplay(sid: string): boolean {
  const rt = registry.replays.get(sid);
  if (!rt) return false;
  rt.stop();
  registry.replays.delete(sid);
  return true;
}

/** Rule configuration is shared, so a rules change is pushed to every runtime's subscribers. */
export function publishAll(): void {
  for (const rt of registry.replays.values()) rt.publish();
  for (const rt of registry.privates.values()) rt.publish();
}
