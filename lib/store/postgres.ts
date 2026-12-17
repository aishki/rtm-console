import { type Kysely, type Transaction, sql } from "kysely";
import type { DB } from "@/lib/db/schema";
import { defaultRules } from "@/lib/engine/rules";
import { placeKey } from "@/lib/engine/overrides";
import { domainIdOf } from "@/lib/engine/format";
import type { QueueMapRow } from "@/lib/import/queueMap";
import { ORGS, type OrgId } from "@/lib/orgs";
import { queueKey } from "@/lib/queueStats";
import type { Actor, FloorChoice, Incident, Instance, InvAction, Place, Rule, RuleId, RuleOverride } from "@/lib/types";
import type { AckVia } from "@/lib/engine/record";
import { floorDate, floorMidnight } from "@/lib/floorTime";
import { isFloorChoice } from "@/lib/server/floor";
import { readQueueMapFile } from "./files";
import { clearEvents, readDayCalls, writeEvents } from "./events";
import { actor, hashOf, personOrNull, readCounters, readFloors, shiftFor, writeAcked, writeComment, writeFired, writeFloorFired, writeIncidentMove, writeNotifications } from "./floor";
import type { DbStats, FiredInfo, NotificationSent, RosterNames, SavedSubscription, SourceEvent, Store, WriteStats } from "./store";

/** Edits to one rule by one person within this long become one version, so typing a threshold is not a version per keystroke. */
export const FOLD_MS = 2000;
/** How long to wait before trying a failed write again. Each failure in a row doubles it, up to MAX_RETRY_MS. */
const RETRY_MS = 5000;
/** The longest wait between tries: PostgreSQL logs each failed statement in full, so trying often for hours can fill its disk. */
export const MAX_RETRY_MS = 300_000;
/** Tries before a write that retrying cannot fix is dropped (see `cannotSucceed`). */
export const GIVE_UP_AFTER = 3;

/**
 * Whether a database error will fail the same way however often the write is tried: bad data (class 22),
 * a broken constraint (23), a bad statement (42), a program limit (54), or a malformed message (08P01, which
 * is what a statement over 65,535 parameters gets). A lost connection, a full disk or a database that is
 * starting up are worth waiting for, so they are tried again for as long as it takes.
 */
export function cannotSucceed(err: unknown): boolean {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  if (typeof code !== "string") return false;
  return code === "08P01" || ["22", "23", "42", "54"].includes(code.slice(0, 2));
}
/** Rows per INSERT: well under PostgreSQL's 65,535 parameters for the widest table here. */
const CHUNK = 1000;

type Settings = Pick<Rule, "thr" | "unit" | "sev" | "route" | "on">;

/** A write waiting in the queue. Each is written in its own transaction, in the order they happened. */
type Pending =
  | { kind: "rule"; ruleId: RuleId; by: Actor | null; settings: Settings }
  | { kind: "override"; ruleId: RuleId; by: Actor | null; override: RuleOverride }
  | { kind: "roster"; org: OrgId; roster: RosterNames }
  | { kind: "sub"; s: SavedSubscription }
  | { kind: "unsub"; endpoint: string }
  | { kind: "delivered"; endpoints: Set<string> }
  | { kind: "floor"; floor: FloorChoice; by: Actor | null; at: Date }
  | { kind: "shift"; org: OrgId; date: string }
  | { kind: "fired"; org: OrgId; date: string; rec: Instance; x: FiredInfo }
  | { kind: "acked"; ns: number[]; by: Actor | null; via: AckVia; at: Date }
  | { kind: "comment"; n: number; text: string; at: Date }
  | { kind: "incident"; i: Incident; action: InvAction; by: Actor | null; at: Date }
  | { kind: "floorFired"; org: OrgId; date: string; keys: string[] }
  | { kind: "notes"; rows: NotificationSent[] }
  | { kind: "events"; rows: SourceEvent[] }
  | { kind: "clearEvents"; since: Date };

/** The same person in the same role: edits by one actor fold together. */
const sameActor = (a: Actor | null, b: Actor | null) => a?.who === b?.who && a?.role === b?.role && (a?.domainId ?? null) === (b?.domainId ?? null);
const settingsOf = (r: Rule): Settings => ({ thr: r.thr, unit: r.unit, sev: r.sev, route: r.route, on: r.on });
const chunks = <T>(xs: T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The org a queue map row's Org column names, as queueNamesFor() in lib/orgs.ts reads it. */
const orgNamed = (name: string | undefined): OrgId | null => (name ? ORGS.find(o => norm(o.name) === norm(name))?.id ?? null : null);

async function writeRule(tx: Transaction<DB>, e: Extract<Pending, { kind: "rule" }>): Promise<void> {
  const current = await tx.selectFrom("rules_master as m")
    .innerJoin("rule_version as v", j => j.onRef("v.rule_id", "=", "m.rule_id").onRef("v.version", "=", "m.current_version"))
    .select(["m.current_version", "v.threshold", "v.unit", "v.severity", "v.route_id", "v.enabled"])
    .where("m.rule_id", "=", e.ruleId).forUpdate("m").executeTakeFirst();
  if (!current) throw new Error(`Rule ${e.ruleId} is not in the database: run npm run db:migrate.`);
  const s = e.settings;
  const same = Number(current.threshold) === s.thr && current.unit === s.unit && current.severity === s.sev && current.route_id === s.route && current.enabled === s.on;
  if (same) return; // changed and changed back: nothing new to keep
  const version = current.current_version + 1;
  await tx.insertInto("rule_version").values({ rule_id: e.ruleId, version, threshold: s.thr, unit: s.unit, severity: s.sev, route_id: s.route, enabled: s.on, changed_by: personOrNull(e.by?.who) }).execute();
  await tx.updateTable("rules_master").set({ current_version: version }).where("rule_id", "=", e.ruleId).execute();
  await tx.insertInto("audit_event").values({
    ...actor(e.by), action: "rule.change", target_type: "rules_master", target_id: e.ruleId,
    before: JSON.stringify({ version: current.current_version, threshold: Number(current.threshold), unit: current.unit, severity: current.severity, route_id: current.route_id, enabled: current.enabled }),
    after: JSON.stringify({ version, threshold: s.thr, unit: s.unit, severity: s.sev, route_id: s.route, enabled: s.on }),
  }).execute();
}

type PlaceColumn = "tower_id" | "sub_tower_id" | "lob_id";

/** The tower, sub_tower or lob row a place names, made where missing (an override can name a place before an upload keeps it). */
async function placeRow(tx: Transaction<DB>, p: Place): Promise<{ col: PlaceColumn; id: number }> {
  await tx.insertInto("tower").values({ name: p.tower }).onConflict(oc => oc.column("name").doNothing()).execute();
  const t = await tx.selectFrom("tower").select("tower_id").where("name", "=", p.tower).executeTakeFirstOrThrow();
  if (!p.subTower) return { col: "tower_id", id: t.tower_id };
  await tx.insertInto("sub_tower").values({ tower_id: t.tower_id, name: p.subTower }).onConflict(oc => oc.columns(["tower_id", "name"]).doNothing()).execute();
  const s = await tx.selectFrom("sub_tower").select("sub_tower_id").where("tower_id", "=", t.tower_id).where("name", "=", p.subTower).executeTakeFirstOrThrow();
  if (!p.lob) return { col: "sub_tower_id", id: s.sub_tower_id };
  await tx.insertInto("lob").values({ sub_tower_id: s.sub_tower_id, name: p.lob }).onConflict(oc => oc.columns(["sub_tower_id", "name"]).doNothing()).execute();
  const l = await tx.selectFrom("lob").select("lob_id").where("sub_tower_id", "=", s.sub_tower_id).where("name", "=", p.lob).executeTakeFirstOrThrow();
  return { col: "lob_id", id: l.lob_id };
}

const placeOf = (o: Place): Place => ({ tower: o.tower, subTower: o.subTower, lob: o.lob });

/** A new version of one rule's override at one place, with an audit_event. Nothing when it did not change. */
async function writeOverride(tx: Transaction<DB>, e: Extract<Pending, { kind: "override" }>): Promise<void> {
  const o = e.override;
  const { col, id } = await placeRow(tx, o);
  const current = await tx.selectFrom("rule_override").select(["version", "threshold", "severity", "route_id", "enabled"])
    .where("rule_id", "=", e.ruleId).where(col, "=", id).orderBy("version", "desc").limit(1).forUpdate().executeTakeFirst();
  const next = { threshold: o.thr ?? null, severity: o.sev ?? null, route_id: o.route ?? null, enabled: o.on ?? null };
  const was = current && { threshold: current.threshold === null ? null : Number(current.threshold), severity: current.severity, route_id: current.route_id, enabled: current.enabled };
  const empty = (v: typeof next) => Object.values(v).every(x => x === null);
  // Unchanged, or removing one that was never kept: nothing new to keep.
  if (was ? JSON.stringify(was) === JSON.stringify(next) : empty(next)) return;
  const version = (current?.version ?? 0) + 1;
  await tx.insertInto("rule_override").values({ rule_id: e.ruleId, [col]: id, version, ...next, changed_by: personOrNull(e.by?.who) }).execute();
  await tx.insertInto("audit_event").values({
    ...actor(e.by), action: empty(next) ? "rule_override.remove" : "rule_override.change", target_type: "rule_override", target_id: e.ruleId,
    before: JSON.stringify({ place: placeOf(o), ...(was ?? {}) }), after: JSON.stringify({ place: placeOf(o), version, ...next }),
  }).execute();
}

/** Every rule's current overrides: the latest version per rule and place, leaving out removed ones. */
async function readOverrides(db: Kysely<DB>): Promise<Map<RuleId, RuleOverride[]>> {
  const rows = await db.selectFrom(eb => eb.selectFrom("rule_override as o")
    .leftJoin("lob as l", "l.lob_id", "o.lob_id")
    .leftJoin("sub_tower as s", j => j.on(eb2 => eb2("s.sub_tower_id", "=", eb2.fn.coalesce("o.sub_tower_id", "l.sub_tower_id"))))
    .leftJoin("tower as t", j => j.on(eb2 => eb2("t.tower_id", "=", eb2.fn.coalesce("o.tower_id", "s.tower_id"))))
    .select(["o.override_id", "o.rule_id", "o.threshold", "o.severity", "o.route_id", "o.enabled", "o.scope_level", "t.name as tower", "s.name as sub_tower", "l.name as lob",
      sql<number>`row_number() OVER (PARTITION BY o.rule_id, o.tower_id, o.sub_tower_id, o.lob_id ORDER BY o.version DESC)`.as("rank")])
    .as("v")).selectAll().where("rank", "=", 1).orderBy("override_id").execute();
  const out = new Map<RuleId, RuleOverride[]>();
  for (const r of rows) {
    if (r.threshold === null && r.severity === null && r.route_id === null && r.enabled === null) continue;
    const o: RuleOverride = {
      tower: r.tower ?? "", subTower: r.scope_level === "tower" ? "" : r.sub_tower ?? "", lob: r.scope_level === "lob" ? r.lob ?? "" : "",
      ...(r.threshold !== null && { thr: Number(r.threshold) }), ...(r.severity !== null && { sev: r.severity as Rule["sev"] }),
      ...(r.route_id !== null && { route: r.route_id as Rule["route"] }), ...(r.enabled !== null && { on: r.enabled }),
    };
    const id = r.rule_id as RuleId;
    out.set(id, [...(out.get(id) ?? []), o]);
  }
  return out;
}

/**
 * Each person's LOB from the mapping: the LOB with most of their queues, ties by name. Null when
 * none of their queues is mapped. A mapping row with no org counts for every org.
 */
async function refreshLobs(tx: Transaction<DB>, org?: OrgId): Promise<void> {
  await sql`
    UPDATE person p SET lob_id = (
      SELECT m.lob_id FROM queue_member qm
      JOIN queue q ON q.queue_id = qm.queue_id
      JOIN queue_lob_map m ON m.queue_key = q.name_key AND (m.org_id IS NULL OR m.org_id = q.org_id)
      JOIN lob l ON l.lob_id = m.lob_id
      WHERE qm.person_id = p.person_id
      GROUP BY m.lob_id, l.name
      ORDER BY count(*) DESC, l.name
      LIMIT 1
    )
    ${org ? sql`WHERE p.org_id = ${org}` : sql``}`.execute(tx);
}

/** The tower, sub_tower and lob rows for these names, made where missing. Never deleted: overrides point at them. */
async function lobIds(tx: Transaction<DB>, rows: QueueMapRow[]): Promise<Map<string, number>> {
  const towers = [...new Set(rows.map(r => r.tower))];
  if (towers.length) await tx.insertInto("tower").values(towers.map(name => ({ name }))).onConflict(oc => oc.column("name").doNothing()).execute();
  const towerId = new Map((await tx.selectFrom("tower").select(["tower_id", "name"]).execute()).map(t => [t.name, t.tower_id]));

  const subKey = (towerId: number, name: string) => `${towerId}\u0000${name}`;
  const subs = new Map<string, { tower_id: number; name: string }>();
  for (const r of rows) { const t = towerId.get(r.tower)!; subs.set(subKey(t, r.subTower), { tower_id: t, name: r.subTower }); }
  if (subs.size) await tx.insertInto("sub_tower").values([...subs.values()]).onConflict(oc => oc.columns(["tower_id", "name"]).doNothing()).execute();
  const subId = new Map((await tx.selectFrom("sub_tower").select(["sub_tower_id", "tower_id", "name"]).execute()).map(s => [subKey(s.tower_id, s.name), s.sub_tower_id]));

  const lobKey = (subId: number, name: string) => `${subId}\u0000${name}`;
  const lobs = new Map<string, { sub_tower_id: number; name: string }>();
  const rowSub = (r: QueueMapRow) => subId.get(subKey(towerId.get(r.tower)!, r.subTower))!;
  for (const r of rows) { const s = rowSub(r); lobs.set(lobKey(s, r.lob), { sub_tower_id: s, name: r.lob }); }
  if (lobs.size) await tx.insertInto("lob").values([...lobs.values()]).onConflict(oc => oc.columns(["sub_tower_id", "name"]).doNothing()).execute();
  const lobId = new Map((await tx.selectFrom("lob").select(["lob_id", "sub_tower_id", "name"]).execute()).map(l => [lobKey(l.sub_tower_id, l.name), l.lob_id]));

  const out = new Map<string, number>();
  for (const r of rows) out.set(queueKey(r.queue), lobId.get(lobKey(rowSub(r), r.lob))!);
  return out;
}

async function writeQueueMap(tx: Transaction<DB>, rows: QueueMapRow[], by: Actor | null, action: string): Promise<void> {
  const before = await tx.selectFrom("queue_lob_map").select(sql<string>`count(*)`.as("n")).executeTakeFirstOrThrow();
  const ids = await lobIds(tx, rows);
  await tx.deleteFrom("queue_lob_map").execute();
  const values = rows.map((r, i) => ({
    queue_key: queueKey(r.queue), queue_name: r.queue, lob_id: ids.get(queueKey(r.queue))!,
    region: r.region ?? null, org_name: r.org ?? null, org_id: orgNamed(r.org), position: i,
  }));
  for (const part of chunks(values)) await tx.insertInto("queue_lob_map").values(part).execute();
  await refreshLobs(tx);
  await tx.insertInto("audit_event").values({
    ...actor(by), action, target_type: "queue_lob_map", target_id: null,
    before: JSON.stringify({ queues: Number(before.n) }),
    after: JSON.stringify({ queues: rows.length, towers: [...new Set(rows.map(r => r.tower))] }),
  }).execute();
}

/**
 * An org's roster as rows: its watched queues, its people (agents and the leaders above them) and
 * who is on which queue. People and queues no longer on it are kept, marked as not on it.
 */
async function writeRoster(tx: Transaction<DB>, org: OrgId, r: RosterNames): Promise<void> {
  // Without Genesys queue IDs (a roster saved before they were sent) there is nothing to key queues by.
  if (!r.queues?.length) return;
  const agents = r.agents.filter((a): a is typeof a & { uid: string } => !!a.uid);

  // Queues: the first queue with a name is the one its members are listed under.
  const idByName = new Map<string, string>();
  for (const q of r.queues) if (!idByName.has(q.name)) idByName.set(q.name, q.id);
  const queueRows = r.queues.map((q, i) => ({ queue_id: q.id, org_id: org, name: q.name, name_key: queueKey(q.name), division: q.division ?? null, watched: true, position: i }));
  await tx.updateTable("queue").set({ watched: false, position: null }).where("org_id", "=", org).execute();
  for (const part of chunks(queueRows)) {
    await tx.insertInto("queue").values(part).onConflict(oc => oc.column("queue_id").doUpdateSet(eb => ({
      org_id: eb.ref("excluded.org_id"), name: eb.ref("excluded.name"), name_key: eb.ref("excluded.name_key"),
      division: sql<string | null>`coalesce(excluded.division, queue.division)`, watched: true, position: eb.ref("excluded.position"), last_seen: sql`now()`,
    }))).execute();
  }

  // People: everyone on the roster, and the leaders in the reporting lines.
  const people = new Map<string, { name: string; supervisor?: string | null; pos: number | null; lastLogin?: string }>();
  agents.forEach((a, i) => people.set(a.uid, { name: a.name, pos: i, lastLogin: a.lastLogin }));
  for (const p of r.people ?? []) {
    const known = people.get(p.uid);
    people.set(p.uid, { name: known?.name ?? p.name, supervisor: p.supervisor, pos: known?.pos ?? null, lastLogin: known?.lastLogin });
  }
  const lines = !!r.people;
  const personRows = [...people].map(([uid, p]) => ({
    person_id: uid, org_id: org, name: p.name, domain_id: domainIdOf(p.name) || null,
    // A supervisor outside these people is not kept: the foreign key needs their row.
    supervisor_id: p.supervisor && people.has(p.supervisor) ? p.supervisor : null,
    lines_at: lines && p.supervisor !== undefined ? sql<Date>`now()` : null,
    active: true, roster_pos: p.pos, last_login_at: p.lastLogin ?? null,
  }));
  await tx.updateTable("person").set({ active: false, roster_pos: null }).where("org_id", "=", org).execute();
  for (const part of chunks(personRows)) {
    await tx.insertInto("person").values(part).onConflict(oc => oc.column("person_id").doUpdateSet(eb => ({
      org_id: eb.ref("excluded.org_id"), name: eb.ref("excluded.name"), domain_id: eb.ref("excluded.domain_id"),
      // Without lines in this roster, the ones found before stay.
      supervisor_id: lines ? eb.ref("excluded.supervisor_id") : eb.ref("person.supervisor_id"),
      lines_at: lines ? eb.ref("excluded.lines_at") : eb.ref("person.lines_at"),
      active: true, roster_pos: eb.ref("excluded.roster_pos"), last_seen: sql`now()`,
      // A roster without login times keeps the last one known.
      last_login_at: sql<Date | null>`coalesce(excluded.last_login_at, person.last_login_at)`,
    }))).execute();
  }

  // Membership: each agent's home queue (their team) is position 0, then the others in roster order.
  const queuesOf = new Map<string, string[]>();
  for (const a of agents) { const id = idByName.get(a.team); if (id) queuesOf.set(a.uid, [id]); }
  for (const [name, uids] of Object.entries(r.members ?? {})) {
    const id = idByName.get(name);
    if (!id) continue;
    for (const uid of uids) {
      if (!people.has(uid)) continue;
      const list = queuesOf.get(uid) ?? [];
      if (!list.includes(id)) list.push(id);
      queuesOf.set(uid, list);
    }
  }
  const memberRows = [...queuesOf].flatMap(([uid, ids]) => ids.map((queue_id, position) => ({ queue_id, person_id: uid, position })));
  await tx.deleteFrom("queue_member").where("queue_id", "in", tx.selectFrom("queue").select("queue_id").where("org_id", "=", org)).execute();
  for (const part of chunks(memberRows)) await tx.insertInto("queue_member").values(part).execute();

  await refreshLobs(tx, org);
}

async function readRoster(db: Kysely<DB>, org: OrgId): Promise<RosterNames | null> {
  const queues = await db.selectFrom("queue").select(["queue_id", "name", "division"]).where("org_id", "=", org).where("watched", "=", true).orderBy("position").execute();
  const agents = await db.selectFrom("person").select(["person_id", "name", "last_login_at"]).where("org_id", "=", org).where("active", "=", true).where("roster_pos", "is not", null).orderBy("roster_pos").execute();
  if (!queues.length || !agents.length) return null;
  const membership = await db.selectFrom("queue_member as qm").innerJoin("queue as q", "q.queue_id", "qm.queue_id").innerJoin("person as p", "p.person_id", "qm.person_id")
    .select(["q.name", "qm.person_id", "qm.position"]).where("q.org_id", "=", org).where("q.watched", "=", true).where("p.roster_pos", "is not", null)
    .orderBy("q.position").orderBy("p.roster_pos").execute();
  const home = new Map(membership.filter(m => m.position === 0).map(m => [m.person_id, m.name]));
  const members: Record<string, string[]> = Object.fromEntries(queues.map(q => [q.name, [] as string[]]));
  for (const m of membership) members[m.name].push(m.person_id);
  const lined = await db.selectFrom("person").select(["person_id", "name", "supervisor_id"]).where("org_id", "=", org).where("active", "=", true).where("lines_at", "is not", null).execute();
  return {
    org: queues.map(q => ({ team: q.name, tl: "", mgr: "", lob: q.name })),
    agents: agents.map(a => ({ uid: a.person_id, name: a.name, team: home.get(a.person_id) ?? queues[0].name, ...(a.last_login_at && { lastLogin: a.last_login_at.toISOString() }) })),
    members,
    ...(lined.length && { people: lined.map(p => ({ uid: p.person_id, name: p.name, supervisor: p.supervisor_id })) }),
    queues: queues.map(q => ({ id: q.queue_id, name: q.name, ...(q.division !== null && { division: q.division }) })),
  };
}

async function readQueueMap(db: Kysely<DB>): Promise<QueueMapRow[]> {
  const rows = await db.selectFrom("queue_lob_map as m").innerJoin("lob as l", "l.lob_id", "m.lob_id")
    .innerJoin("sub_tower as s", "s.sub_tower_id", "l.sub_tower_id").innerJoin("tower as t", "t.tower_id", "s.tower_id")
    .select(["t.name as tower", "s.name as subTower", "l.name as lob", "m.queue_name", "m.region", "m.org_name"]).orderBy("m.position").execute();
  return rows.map(r => ({ tower: r.tower, subTower: r.subTower, lob: r.lob, queue: r.queue_name, ...(r.region !== null && { region: r.region }), ...(r.org_name !== null && { org: r.org_name }) }));
}

/**
 * Keeps records in PostgreSQL. Writes wait in a queue, in the order they happened, and each is
 * written in its own transaction; a failed write is tried again after a growing wait, with the ones after it, in the same order,
 * unless retrying cannot fix it: then it is dropped after a few tries so the rest can go on.
 * `importDir` is where the files from before the database are read once, while their tables are empty.
 */
export function postgresStore(db: Kysely<DB>, opts: { foldMs?: number; retryMs?: number; log?: (msg: string) => void; importDir?: string | null } = {}): Store {
  const foldMs = opts.foldMs ?? FOLD_MS;
  const retryMs = opts.retryMs ?? RETRY_MS;
  /** How many times each write at the head of the queue has failed. */
  const failures = new WeakMap<Pending, number>();
  const logTo = opts.log ?? (msg => console.error(msg));
  /** Writes dropped since start-up, and the last failure, for the Developer area. */
  let dropped = 0;
  let lastProblem: WriteStats["lastProblem"] = null;
  const log = (msg: string) => { lastProblem = { at: new Date().toISOString(), text: msg }; logTo(msg); };
  const queue: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  /** The write going to the database right now, which must not be changed under it. */
  let inFlight: Pending | null = null;

  /** When the next flush is due. A write that can wait never puts off one already due sooner. */
  let due = Infinity;
  /** Failures since a write last went through (or was dropped), and when the next try may start: a new write does not bring it forward. */
  let failedInRow = 0;
  let retryAt = 0;
  const schedule = (wait: number) => {
    const now = Date.now();
    const at = Math.max(now + wait, retryAt);
    if (timer !== undefined && at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => { timer = undefined; due = Infinity; void flush(); }, at - now);
    timer.unref?.();
  };

  const writeOne = (e: Pending) => db.transaction().execute(async tx => {
    switch (e.kind) {
      case "rule": return writeRule(tx, e);
      case "override": return writeOverride(tx, e);
      case "roster": return writeRoster(tx, e.org, e.roster);
      case "sub": {
        const { sub, domainId, sessionHash, userAgent } = e.s;
        const row = { endpoint_hash: hashOf(sub.endpoint), endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, domain_id: domainId, session_hash: sessionHash, user_agent: userAgent ?? null };
        await tx.insertInto("push_subscription").values(row).onConflict(oc => oc.column("endpoint_hash").doUpdateSet({
          p256dh: row.p256dh, auth: row.auth, domain_id: row.domain_id, session_hash: row.session_hash, user_agent: row.user_agent, updated_at: sql`now()`,
        })).execute();
        return;
      }
      case "delivered": {
        for (const some of chunks([...e.endpoints].map(hashOf))) {
          await tx.updateTable("push_subscription").set({ last_success_at: sql`now()` }).where("endpoint_hash", "in", some).execute();
        }
        return;
      }
      case "unsub": { await tx.deleteFrom("push_subscription").where("endpoint_hash", "=", hashOf(e.endpoint)).execute(); return; }
      case "floor": {
        // Past feed.switch rows (the floor everyone saw, before each person chose their own) stay as history.
        await tx.insertInto("audit_event").values({
          at: e.at, ...actor(e.by), action: "floor.choose", target_type: "floor", target_id: e.floor, after: JSON.stringify({ floor: e.floor }),
        }).execute();
        return;
      }
      case "shift": { await shiftFor(tx, e.org, e.date); return; }
      case "fired": return writeFired(tx, e.org, e.date, e.rec, e.x);
      case "acked": return writeAcked(tx, e.ns, e.by, e.via, e.at);
      case "comment": return writeComment(tx, e.n, e.text, e.at);
      case "incident": return writeIncidentMove(tx, e.i, e.action, e.by, e.at);
      case "floorFired": return writeFloorFired(tx, e.org, e.date, e.keys);
      case "notes": return writeNotifications(tx, e.rows);
      case "events": return writeEvents(tx, e.rows);
      case "clearEvents": return clearEvents(tx, e.since);
    }
  });

  const describe = (e: Pending): string => {
    switch (e.kind) {
      case "rule": return "rule changes";
      case "override": return "rule overrides";
      case "roster": return `the ${e.org} roster`;
      case "floor": return "a floor choice";
      case "shift": return `the ${e.org} shift for ${e.date}`;
      case "fired": return `call-out ${e.rec.n}`;
      case "acked": return "acknowledgements";
      case "comment": return `the reason on call-out ${e.n}`;
      case "incident": return `incident ${e.i.inc}`;
      case "floorFired": return "the queue rules in breach";
      case "notes": return "desktop alert deliveries";
      case "events": return `${e.rows.length} Genesys updates`;
      case "clearEvents": return "emptying the day's Genesys updates";
      default: return "desktop alert subscriptions";
    }
  };

  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined; due = Infinity;
    writing = writing.then(async () => {
      while (queue.length) {
        const e = (inFlight = queue[0]);
        try {
          await writeOne(e);
          queue.shift();
          failedInRow = 0; retryAt = 0;
        } catch (err) {
          const why = err instanceof Error ? err.message : err;
          const tries = (failures.get(e) ?? 0) + 1;
          if (cannotSucceed(err) && tries >= GIVE_UP_AFTER) {
            // Trying it forever would hold up every write behind it, and the database logs each failed statement in full.
            queue.shift();
            failures.delete(e);
            dropped++;
            failedInRow = 0; retryAt = 0;
            log(`Saving ${describe(e)} failed ${tries} times in a way trying again cannot fix, so it was dropped. ${why}`);
            continue;
          }
          failures.set(e, tries);
          const wait = Math.min(retryMs * 2 ** failedInRow++, MAX_RETRY_MS);
          retryAt = Date.now() + wait;
          log(`Saving ${describe(e)} failed; trying again in ${wait / 1000}s. ${why}`);
          // A write that arrived during this try may have set an earlier timer.
          clearTimeout(timer);
          timer = undefined; due = Infinity;
          schedule(wait);
          return;
        } finally {
          inFlight = null;
        }
      }
    });
    return writing;
  }

  const enqueue = (e: Pending, ms = 0) => { queue.push(e); schedule(ms); };

  /** Each org's saved floor for today, with its agents' calls rebuilt from today's events. */
  async function floorsWithCalls() {
    const now = new Date();
    const today = floorDate(now);
    const floors = await readFloors(db, today);
    const calls = await readDayCalls(db, today, floorMidnight(now));
    for (const [org, f] of Object.entries(floors)) if (f) f.calls = calls[org as OrgId] ?? {};
    return floors;
  }

  /** The files from before there was a database, read once while their tables are empty. */
  async function importFiles(): Promise<void> {
    if (opts.importDir === null) return;
    const empty = await db.selectFrom("queue_lob_map").select("queue_key").limit(1).executeTakeFirst();
    if (empty) return;
    const rows = readQueueMapFile(opts.importDir);
    if (!rows.length) return;
    const seen = new Set<string>();
    const one = rows.filter(r => { const k = queueKey(r.queue); if (seen.has(k)) return false; seen.add(k); return true; });
    await db.transaction().execute(tx => writeQueueMap(tx, one, null, "queue_lob_map.import"));
    logTo(`Imported the queue map from .rtm/queue-map.json: ${one.length} queues.`);
  }

  return {
    kind: "postgres",

    writeStats: () => ({ queued: queue.length, failing: failedInRow, dropped, lastProblem }),

    async dbStats(): Promise<DbStats> {
      const size = await sql<{ bytes: string }>`SELECT pg_database_size(current_database())::text AS bytes`.execute(db);
      // A partitioned table holds nothing itself: its size and rows are its partitions'.
      const tables = await sql<{ name: string; bytes: string; rows: string }>`
        SELECT name, bytes::text AS bytes, rows::text AS rows FROM (
          SELECT c.relname AS name,
            (SELECT COALESCE(SUM(pg_total_relation_size(t.relid)), 0) FROM pg_partition_tree(c.oid) t)::bigint AS bytes,
            (SELECT COALESCE(SUM(GREATEST(p.reltuples, 0)), 0) FROM pg_partition_tree(c.oid) t JOIN pg_class p ON p.oid = t.relid)::bigint AS rows
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        ) s ORDER BY s.bytes DESC LIMIT 12`.execute(db);
      return { bytes: Number(size.rows[0]?.bytes ?? 0), tables: tables.rows.map(t => ({ name: t.name, bytes: Number(t.bytes), rows: Number(t.rows) })) };
    },

    async loadRules() {
      const rows = await db.selectFrom("rules_master as m")
        .innerJoin("rule_version as v", j => j.onRef("v.rule_id", "=", "m.rule_id").onRef("v.version", "=", "m.current_version"))
        .select(["m.rule_id", "v.threshold", "v.unit", "v.severity", "v.route_id", "v.enabled"])
        .execute();
      const byId = new Map(rows.map(r => [r.rule_id, r]));
      const missing = defaultRules().filter(d => !byId.has(d.id)).map(d => d.id);
      if (missing.length) throw new Error(`Rules missing from the database (${missing.join(", ")}): run npm run db:migrate.`);
      const overrides = await readOverrides(db);
      // Names and conditions come from the code; the editable settings from the database.
      return defaultRules().map(d => {
        const r = byId.get(d.id)!;
        const o = d.type === "system" ? undefined : overrides.get(d.id);
        return { ...d, thr: Number(r.threshold), unit: r.unit, sev: r.severity as Rule["sev"], route: r.route_id as Rule["route"], on: r.enabled, ...(o && { overrides: o }) };
      });
    },

    ruleChanged(rule, by = null) {
      const last = queue.at(-1);
      // Folded into the last edit while it is still waiting, if it was the same rule by the same person.
      if (last?.kind === "rule" && last !== inFlight && last.ruleId === rule.id && sameActor(last.by, by)) last.settings = settingsOf(rule);
      else queue.push({ kind: "rule", ruleId: rule.id, by, settings: settingsOf(rule) });
      schedule(foldMs);
    },

    overrideChanged(ruleId, override, by = null) {
      const last = queue.at(-1);
      const o = { ...override };
      // Folded into the last edit while it is still waiting, if it was the same override by the same person.
      if (last?.kind === "override" && last !== inFlight && last.ruleId === ruleId && sameActor(last.by, by) && placeKey(last.override) === placeKey(o)) last.override = o;
      else queue.push({ kind: "override", ruleId, by, override: o });
      schedule(foldMs);
    },

    async loadBoot() {
      await importFiles();
      const queueMap = await readQueueMap(db);
      const rosters: Partial<Record<OrgId, RosterNames | null>> = {};
      for (const o of ORGS) rosters[o.id] = await readRoster(db, o.id);
      const subs = await db.selectFrom("push_subscription").select(["endpoint", "p256dh", "auth", "domain_id", "session_hash", "user_agent"]).execute();
      return {
        queueMap, rosters, floors: await floorsWithCalls(), ...(await readCounters(db)),
        subscriptions: subs.map(s => ({ sub: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, domainId: s.domain_id, sessionHash: s.session_hash, ...(s.user_agent !== null && { userAgent: s.user_agent }) })),
      };
    },

    async createSession(s) {
      await db.insertInto("app_session").values({
        session_hash: s.hash, domain_id: s.domainId, name: s.name, created_at: s.createdAt, expires_at: s.expiresAt,
        checked_at: s.checkedAt, pwd_changed_at: s.pwdChangedAt, ip: s.ip, user_agent: s.userAgent, floor: s.floor,
      }).execute();
    },
    async readSessionRow(hash, now) {
      const r = await db.selectFrom("app_session").selectAll().where("session_hash", "=", hash).where("expires_at", ">", now).executeTakeFirst();
      return r ? { hash: r.session_hash, domainId: r.domain_id, name: r.name, createdAt: r.created_at, expiresAt: r.expires_at, checkedAt: r.checked_at, pwdChangedAt: r.pwd_changed_at, ip: r.ip, userAgent: r.user_agent, floor: isFloorChoice(r.floor) ? r.floor : null } : null;
    },
    async sessionChecked(hash, at) {
      await db.updateTable("app_session").set({ checked_at: at }).where("session_hash", "=", hash).execute();
    },
    async setSessionFloor(hash, floor) {
      await db.updateTable("app_session").set({ floor }).where("session_hash", "=", hash).execute();
    },
    async deleteSession(hash) {
      await flush(); // a subscription still waiting to be written would otherwise outlive its session
      return db.transaction().execute(async tx => {
        const gone = await tx.deleteFrom("push_subscription").where("session_hash", "=", hash).returning("endpoint").execute();
        await tx.deleteFrom("app_session").where("session_hash", "=", hash).execute();
        return gone.map(r => r.endpoint);
      });
    },
    async purgeSessions(now) {
      await flush();
      return db.transaction().execute(async tx => {
        const ended = tx.selectFrom("app_session").select("session_hash").where("expires_at", "<=", now);
        const gone = await tx.deleteFrom("push_subscription").where("session_hash", "in", ended).returning("endpoint").execute();
        await tx.deleteFrom("app_session").where("expires_at", "<=", now).execute();
        // Orphans: no session recorded, or one that is gone (a save that raced a sign-out).
        const orphans = await sql<{ endpoint: string }>`DELETE FROM push_subscription WHERE session_hash IS NULL OR NOT EXISTS (SELECT 1 FROM app_session s WHERE s.session_hash = push_subscription.session_hash) RETURNING endpoint`.execute(tx);
        return [...gone, ...orphans.rows].map(r => r.endpoint);
      });
    },

    async saveQueueMap(rows, by) {
      await flush(); // anything waiting goes first, so the order stays as it happened
      await db.transaction().execute(tx => writeQueueMap(tx, rows, by, "queue_lob_map.upload"));
    },

    rosterChanged(org, roster) {
      // Only the latest roster for an org matters: one still waiting is replaced where it stands.
      const waiting = queue.findIndex(e => e !== inFlight && e.kind === "roster" && e.org === org);
      if (waiting >= 0) queue[waiting] = { kind: "roster", org, roster };
      else enqueue({ kind: "roster", org, roster }, 1000);
    },
    subscriptionSaved(s) { enqueue({ kind: "sub", s }); },
    subscriptionDelivered(endpoint) {
      // Deliveries are many and only the time matters: they gather in one waiting write.
      const waiting = queue.find((e): e is Extract<Pending, { kind: "delivered" }> => e !== inFlight && e.kind === "delivered");
      if (waiting) waiting.endpoints.add(endpoint);
      else enqueue({ kind: "delivered", endpoints: new Set([endpoint]) }, 30_000);
    },
    subscriptionRemoved(endpoint) { enqueue({ kind: "unsub", endpoint }); },
    floorChosen(by, floor, at) { enqueue({ kind: "floor", floor, by, at }); },

    shiftStarted(org, date) { enqueue({ kind: "shift", org, date }); },
    // The engine hands over its own objects, which change later: each write keeps a copy as it was.
    instanceFired(org, date, rec, x) { enqueue({ kind: "fired", org, date, rec: { ...rec }, x: { ...x, incident: x.incident && { ...x.incident } } }); },
    instancesAcked(ns, by, via, at) { enqueue({ kind: "acked", ns: [...ns], by, via, at }); },
    instanceCommented(n, text, at) { enqueue({ kind: "comment", n, text, at }); },
    incidentMoved(i, action, by, at) { enqueue({ kind: "incident", i: { ...i }, action, by, at }); },
    floorFiredChanged(org, date, keys) {
      // Only the latest matters: one still waiting for the same org and day is replaced where it stands.
      const waiting = queue.findIndex(e => e !== inFlight && e.kind === "floorFired" && e.org === org && e.date === date);
      if (waiting >= 0) queue[waiting] = { kind: "floorFired", org, date, keys: [...keys] };
      else enqueue({ kind: "floorFired", org, date, keys: [...keys] });
    },
    notificationSent(n) {
      // Many go out at once: they gather in one waiting write.
      const waiting = queue.find((e): e is Extract<Pending, { kind: "notes" }> => e !== inFlight && e.kind === "notes");
      if (waiting) waiting.rows.push(n);
      else enqueue({ kind: "notes", rows: [n] }, 5000);
    },
    eventsReceived(events) {
      if (!events.length) return;
      // They join the last write when it is events too, so none jumps ahead of an emptying queued after it.
      const last = queue.at(-1);
      if (last?.kind === "events" && last !== inFlight) last.rows.push(...events);
      else enqueue({ kind: "events", rows: [...events] }, 1000);
    },
    eventsCleared(since) { enqueue({ kind: "clearEvents", since }); },

    flush,

    async close() {
      await flush();
      await db.destroy();
    },
  };
}
