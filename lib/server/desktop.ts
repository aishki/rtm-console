import { createHash, timingSafeEqual } from "node:crypto";
import type { Instance } from "@/lib/types";
import type { EngineState } from "@/lib/engine/escalation";
import { firstName } from "@/lib/engine/escalation";
import { domainIdOf } from "@/lib/engine/format";
import { ruleFor } from "@/lib/engine/overrides";
import { nudgeCopy } from "@/lib/engine/rules";
import type { Engine } from "@/lib/engine/engine";
import type { Runtime } from "./runtime";
import { env } from "@/lib/env";

// The agent desktop app's API (/api/desktop). The app polls an agent's open nudges by Domain ID,
// shows one pop-up per nudge, and acknowledges each one, with an optional reason. Acks go through
// the engine like the console's, so the agent's web pop-up, the TL's view and the ledger all clear
// at once. The app has no browser to unlock, so it sends a key instead (X-RTM-Key): the live key
// reaches the floor, and the test key a test list that never touches the floor, ledger or database.

export const KEY_HEADER = "x-rtm-key";
/** Remarks are saved as the agent's reason, which the console and database cap at 140 characters. */
export const REMARKS_MAX = 140;

/** One nudge as the desktop app gets it. `id` is RTM's call-out number, the one to acknowledge. */
export interface DesktopNudge {
  id: number;
  usdomain: string;
  /** The pop-up's heading, as on the web: "Maria, quick heads up". */
  title: string;
  /** The pop-up's message, as on the web. */
  prompt: string;
  /** The rule that fired, e.g. "Overbreak". */
  rule: string;
  status: "open" | "acked";
  /** The agent's reason, once they have given one. */
  remarks: string | null;
}

export type Failure = { status: number; error: string };
/** An ack's reply: the nudge, and whether it was acknowledged before this call (a retry, or from the browser). */
export type AckReply = DesktopNudge & { already_acked: boolean };
export type AckResult = { nudge: AckReply } | Failure;

function same(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest(), hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Which key the request carries: the live one, the test one, or neither (null). Unset keys match nothing. */
export function keyKind(sent: string | null, keys: { live?: string; test?: string }): "live" | "test" | null {
  if (!sent) return null;
  if (keys.live && same(sent, keys.live)) return "live";
  if (keys.test && same(sent, keys.test)) return "test";
  return null;
}

/** The key a desktop request carries, checked against this server's settings. */
export const requestKey = (req: Request): "live" | "test" | null =>
  keyKind(req.headers.get(KEY_HEADER), { live: env().RTM_DESKTOP_KEY, test: env().RTM_DESKTOP_TEST_KEY });

/** Answers are per agent and change by the second, so nothing on the way (nginx, a proxy) may keep a copy. */
const NO_STORE = { "Cache-Control": "no-store" };
export const reply = (body: unknown, status = 200): Response => Response.json(body, { status, headers: NO_STORE });
export const fail = ({ status, error }: Failure): Response => reply({ error }, status);
export const NO_KEY: Failure = { status: 401, error: "Missing or wrong key. Send it in the X-RTM-Key header." };
export const BAD_DOMAIN: Failure = { status: 400, error: "usdomain must be a Domain ID such as AH35246." };

/** A Domain ID as RTM stores it ("AH35246"): trimmed and upper-cased. Null when it is not one. */
export function parseDomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim().toUpperCase();
  return /^[A-Z0-9]{4,12}$/.test(id) ? id : null;
}

/**
 * The reason from a request body: absent or blank is none (null); too long or not text is an error.
 * Control characters become spaces, so every reason can be saved as text.
 */
export function parseRemarks(raw: unknown): string | null | Failure {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return { status: 400, error: "remarks must be text." };
  const text = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
  if (text.length > REMARKS_MAX) return { status: 400, error: `remarks are limited to ${REMARKS_MAX} characters.` };
  return text || null;
}

// How often each agent's app may call, so one stuck in a loop cannot slow the console for everyone.
// Counted per Domain ID, not per address: the office's PCs may share one. In memory, per process.
export const RATE_WINDOW_MS = 60_000;
export const RATE_MAX = { list: 60, ack: 30 } as const;
/** The most counts kept, so made-up Domain IDs cannot grow the map without end. */
export const RATE_MAX_ENTRIES = 5000;
type Count = { n: number; until: number };
const rg = globalThis as typeof globalThis & { __rtmDesktopRate?: Map<string, Count> };
const counts = (): Map<string, Count> => (rg.__rtmDesktopRate ??= new Map());

/** Count one call. Seconds until the agent's app may call again, or 0 when this call may go ahead. */
export function rateWait(key: "live" | "test", action: keyof typeof RATE_MAX, domain: string, now = Date.now()): number {
  const m = counts(), k = `${key}:${action}:${domain}`, c = m.get(k);
  if (c && c.until > now) {
    if (c.n >= RATE_MAX[action]) return Math.ceil((c.until - now) / 1000);
    c.n++;
    return 0;
  }
  // Put back at the end, so the map stays oldest window first and the first entry is the one to drop.
  m.delete(k);
  if (m.size >= RATE_MAX_ENTRIES) m.delete(m.keys().next().value!);
  m.set(k, { n: 1, until: now + RATE_WINDOW_MS });
  return 0;
}

/** The 429 for a call over the limit, or null when it may go ahead. */
export function tooMany(key: "live" | "test", action: keyof typeof RATE_MAX, domain: string): Response | null {
  const wait = rateWait(key, action, domain);
  return wait ? Response.json({ error: "Too many requests. Try again after the seconds in Retry-After." }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(wait) } }) : null;
}

/** Tests only: forget every count. */
export const resetRate = (): void => { delete rg.__rtmDesktopRate; };

/** Did this call-out nudge the agent? Those at the nudge stage did, and the critical route also nudges at the leader stage. */
function nudged(S: EngineState, r: Instance): boolean {
  if (r.isFloor || !r.agentId) return false;
  if (r.stage === "nudge") return true;
  const rule = S.rules.find(x => x.id === r.ruleId);
  return r.stage === "lead" && !!rule && ruleFor(rule, r.place).route === "critical";
}

/** The floor's agents with this Domain ID, by uid: read from the end of their Genesys name. */
function uidsFor(S: EngineState, domain: string): Set<string> {
  return new Set(S.agents.filter(a => domainIdOf(a.name) === domain).map(a => a.uid));
}

type Floor = Pick<Runtime, "nudgeOf"> & { engine: Pick<Engine, "S"> };

function toDesktop(rt: Floor, r: Instance, domain: string): DesktopNudge {
  const S = rt.engine.S;
  const seen = rt.nudgeOf(r.n);
  let title = `${firstName(r.agent)}, quick heads up`, prompt = seen?.body;
  if (seen) title = `${seen.first}, quick heads up`;
  else {
    // After a restart the nudge as sent is gone: word it again from the agent as they are now.
    const agent = S.agents.find(a => a.uid === r.agentId), rule = S.rules.find(x => x.id === r.ruleId);
    if (agent && rule) prompt = nudgeCopy(ruleFor(rule, r.place), agent, S.rules);
  }
  return { id: r.n, usdomain: domain, title, prompt: prompt ?? `${r.rule}: ${r.cond}, now ${r.val}.`, rule: r.rule, status: r.status, remarks: r.cmt };
}

/** The agent's open nudges, oldest first, so pop-ups appear in the order they fired. An agent not on the floor has none. */
export function openNudges(rt: Floor, domain: string): DesktopNudge[] {
  const S = rt.engine.S, uids = uidsFor(S, domain);
  if (!uids.size) return [];
  const out: DesktopNudge[] = [];
  // The ledger is newest first.
  for (let i = S.ledger.length - 1; i >= 0; i--) {
    const r = S.ledger[i]!;
    if (r.status === "open" && uids.has(r.agentId ?? "") && nudged(S, r)) out.push(toDesktop(rt, r, domain));
  }
  return out;
}

/**
 * Acknowledge nudge `id` for the agent, saving `remarks` as their reason. Acknowledging one that is
 * already acknowledged (say, from the browser) succeeds, so the app just closes its pop-up. Another
 * agent's call-out, or one that nudged nobody, is reported as not found.
 */
export function ackNudge(rt: Floor & Pick<Runtime, "engine" | "publish">, domain: string, id: number, remarks: string | null): AckResult {
  const S = rt.engine.S;
  const r = S.ledger.find(x => x.n === id);
  if (!r || !uidsFor(S, domain).has(r.agentId ?? "") || !nudged(S, r)) return { status: 404, error: "No nudge with that id for this agent." };
  // Already acknowledged (a repeat, or from the browser): change nothing, so a late call cannot replace the reason given.
  if (r.status !== "open") return { nudge: { ...toDesktop(rt, r, domain), already_acked: true } };
  if (remarks) rt.engine.comment(id, remarks, false);
  rt.engine.ack(id, { role: "agent", who: r.agentId }, "desktop");
  rt.publish();
  return { nudge: { ...toDesktop(rt, r, domain), already_acked: false } };
}

/** Every org's open nudges for the agent, merged oldest first. Call-out numbers are unique across org runtimes, so `id` orders them. */
export function openNudgesAcross(floors: Floor[], domain: string): DesktopNudge[] {
  return floors.flatMap(rt => openNudges(rt, domain)).sort((a, b) => a.id - b.id);
}

/** Acknowledge nudge `id` on whichever org's floor holds it. An id no org has for this agent is not found. */
export function ackNudgeAcross(floors: (Floor & Pick<Runtime, "engine" | "publish">)[], domain: string, id: number, remarks: string | null): AckResult {
  for (const rt of floors) {
    const res = ackNudge(rt, domain, id, remarks);
    if (!("error" in res)) return res;
  }
  return { status: 404, error: "No nudge with that id for this agent." };
}

// ---------- the test list (test key only) ----------

/** Test nudges are numbered from here, well clear of real call-out numbers in a test. */
const TEST_FIRST_ID = 900001;
/** The most open test nudges one Domain ID may hold. */
export const TEST_MAX_OPEN = 20;
/** Acknowledged test nudges kept per Domain ID (so a repeat ack still succeeds), and the most Domain IDs the test list holds. */
const TEST_KEEP_ACKED = 20, TEST_MAX_DOMAINS = 50;
const SAMPLES: { rule: string; prompt: string }[] = [
  { rule: "Overbreak", prompt: "Your break has run 15:00, past the scheduled window. Please head back to Available." },
  { rule: "Extended ACW", prompt: "You've been in after-call work for 2:30. If the case is closed, set yourself back to Available." },
  { rule: "Unscheduled Aux", prompt: "You've been in Aux Personal for 10:00. Your team needs you on the queue, so head back when you can." },
  { rule: "Long hold", prompt: "The member has been on hold for 3:00. Check back in, or take them off hold if you're ready." },
  { rule: "Short call", prompt: "That last call released in under 10s. If it dropped, log it; if the member hung up, no action needed. This is tracked for patterns." },
];

interface TestList { next: number; byDomain: Map<string, DesktopNudge[]> }
const g = globalThis as typeof globalThis & { __rtmDesktopTest?: TestList };
const testList = (): TestList => (g.__rtmDesktopTest ??= { next: TEST_FIRST_ID, byDomain: new Map() });

/** Add `count` open test nudges for the Domain ID (after emptying its list when `clear`). Returns its open ones. */
export function seedTest(domain: string, count: number, clear = false): DesktopNudge[] | Failure {
  const t = testList();
  const list = clear ? [] : (t.byDomain.get(domain) ?? []);
  const open = list.filter(x => x.status === "open").length;
  if (!t.byDomain.has(domain) && t.byDomain.size >= TEST_MAX_DOMAINS) return { status: 400, error: `The test list holds at most ${TEST_MAX_DOMAINS} Domain IDs.` };
  if (open + count > TEST_MAX_OPEN) return { status: 400, error: `A Domain ID can hold at most ${TEST_MAX_OPEN} open test nudges. Send "clear": true to start over.` };
  for (let i = 0; i < count; i++) {
    const s = SAMPLES[(t.next - TEST_FIRST_ID) % SAMPLES.length]!;
    list.push({ id: t.next++, usdomain: domain, title: "Test, quick heads up", prompt: s.prompt, rule: s.rule, status: "open", remarks: null });
  }
  // Keep only the latest acknowledged ones, so repeated seeding cannot grow the list without end.
  const acked = list.filter(x => x.status === "acked");
  const drop = new Set(acked.slice(0, Math.max(0, acked.length - TEST_KEEP_ACKED)));
  t.byDomain.set(domain, list.filter(x => !drop.has(x)));
  return testNudges(domain);
}

export const testNudges = (domain: string): DesktopNudge[] => (testList().byDomain.get(domain) ?? []).filter(x => x.status === "open").map(x => ({ ...x }));

export function ackTest(domain: string, id: number, remarks: string | null): AckResult {
  const x = testList().byDomain.get(domain)?.find(n => n.id === id);
  if (!x) return { status: 404, error: "No nudge with that id for this agent." };
  const already = x.status !== "open";
  if (!already) { x.status = "acked"; if (remarks) x.remarks = remarks; }
  return { nudge: { ...x, already_acked: already } };
}

/** Tests only: empty the test list. */
export const resetTest = (): void => { delete g.__rtmDesktopTest; };
