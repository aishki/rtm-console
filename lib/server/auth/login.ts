import type { Floor } from "@/lib/engine/scope";
import { type AccessLists, defaultOrg, groupRole, identifyAcross } from "@/lib/engine/identity";
import type { OrgId } from "@/lib/orgs";
import type { SessionRow, Store } from "@/lib/store/store";
import { landingFor } from "../next";
import type { CgsAuth } from "./cgsauth";
import { normalizeDomainId } from "./domainId";
import { limiter } from "./limits";
import { verifyPassword } from "./password";
import { SESSION_MAX_AGE, STARTING_TEXT, hashSession, newSessionValue } from "./sessions";

// The two sign-in steps: is this Domain ID one that would get in (step 1), and the password (step 2).
// The routes in app/api/login stay thin; everything they answer is decided here.

export const UNKNOWN_TEXT = "We could not find that Domain ID. Check it and try again.";
export const WRONG_TEXT = "Incorrect password. After 10 failed attempts your account locks for 15 minutes.";
export const TEMPORARY_TEXT = "Your password is temporary. Change it in CGS One App, then sign in here.";
export const UNAVAILABLE_TEXT = "Sign-in is unavailable right now. Try again shortly.";
const lockedText = (minutes: number) => `Too many wrong passwords. Try again in ${minutes} minute(s).`;
const busyText = (seconds: number) => `Too many attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`;

export interface LoginDeps {
  /** null while MONGODB_URI_CGSAUTH is unset: nobody gets in. */
  cgs: CgsAuth | null;
  /** Every connected org's floor: roles are worked out from each. */
  floors: () => { org: OrgId; floor: Floor | null }[];
  lists: AccessLists;
  store: Pick<Store, "createSession">;
}

type Refusal<S extends number> = { status: S; error: string };

const MINUTE = 60_000;
// Step 1: per IP + Domain ID, and a total against working through Domain IDs. Step 2: per IP + Domain ID (cgsone's
// figure) and per Domain ID alone, so rotating IPs does not buy more guesses at one account. Step 2 has no total on
// purpose: a floor shares one office IP and signs in at shift start; spraying is bounded by CGSAuth's per-account
// lockout and the audit.
type Limits = { check: ReturnType<typeof limiter>; login: ReturnType<typeof limiter>; loginId: ReturnType<typeof limiter> };
const g = globalThis as typeof globalThis & { __rtmLoginLimits?: Limits };
const limits: Limits = (g.__rtmLoginLimits ??= {} as Limits);
limits.check ??= limiter(30, 300, MINUTE);
limits.login ??= limiter(10, Number.POSITIVE_INFINITY, MINUTE);
limits.loginId ??= limiter(20, Number.POSITIVE_INFINITY, MINUTE);

/** Tests only: forget every count. */
export function resetLimits(): void {
  limits.check.reset();
  limits.login.reset();
  limits.loginId.reset();
}

/** What the "Signing in as" card shows: the Domain ID's two letters, so step 1 says nothing about the person. */
const initialsOf = (domainId: string) => domainId.slice(0, 2);

function unavailable(step: string, e: unknown): Refusal<503> {
  // The error's name and message only: never the request body.
  console.error(`Sign-in ${step} failed: ${e instanceof Error ? `${e.name}: ${e.message}` : "unknown error"}`);
  return { status: 503, error: UNAVAILABLE_TEXT };
}

/**
 * Step 1: whether a Domain ID would get in (an active associate with a CGSAuth credential, whom the role rules let
 * onto the floor). Every "no" gets the same 404, so the answer never says which reason applied. Not audited: it is
 * not a password attempt.
 */
export async function checkDomainId(
  deps: LoginDeps,
  raw: unknown,
  ip: string,
  now: Date = new Date(),
): Promise<{ status: 200; domainId: string; initials: string } | Refusal<404 | 429 | 503>> {
  if (!deps.cgs) return { status: 503, error: UNAVAILABLE_TEXT };
  const domainId = normalizeDomainId(raw);
  if (!domainId) return { status: 404, error: UNKNOWN_TEXT };

  const key = `${ip}|${domainId}`, t = now.getTime();
  const wait = limits.check.wait(key, t);
  if (wait) return { status: 429, error: busyText(wait) };
  limits.check.hit(key, t);

  // Someone in no access group (not a pilot tester) gets the unknown answer before CGSAuth is asked: no existence signal.
  if (!groupRole(domainId, deps.lists)) return { status: 404, error: UNKNOWN_TEXT };
  // While a floor starts and nobody ready has them, every group member gets the same answer, before CGSAuth is asked.
  if (identifyAcross(deps.floors(), domainId, deps.lists) === "starting") return { status: 503, error: STARTING_TEXT };

  let associate, credential;
  try {
    [associate, credential] = await Promise.all([deps.cgs.associate(domainId), deps.cgs.credential(domainId)]);
  } catch (e) {
    return unavailable("check", e);
  }
  if (!associate || !credential) return { status: 404, error: UNKNOWN_TEXT };
  const id = identifyAcross(deps.floors(), domainId, deps.lists);
  if (id === "starting") return { status: 503, error: STARTING_TEXT };
  if (!id) return { status: 404, error: UNKNOWN_TEXT };
  return { status: 200, domainId, initials: initialsOf(domainId) };
}

/**
 * Step 2: for an unlisted ID the role rules first, then the password against CGSAuth (its lockout and audit included),
 * then the role rules again, then open a session. Returns the cookie value to set; only its hash is stored.
 */
export async function signIn(
  deps: LoginDeps,
  body: { domainId: unknown; password: unknown; next?: unknown },
  meta: { ip: string; userAgent: string; now?: Date },
): Promise<{ status: 200; next: string; session: SessionRow; cookie: string } | Refusal<401 | 403 | 404 | 423 | 429 | 503>> {
  const { cgs } = deps;
  if (!cgs) return { status: 503, error: UNAVAILABLE_TEXT };
  const domainId = normalizeDomainId(body.domainId);
  if (!domainId) return { status: 404, error: UNKNOWN_TEXT };
  const now = meta.now ?? new Date();
  const who = { ip: meta.ip, userAgent: meta.userAgent };

  const key = `${meta.ip}|${domainId}`, t = now.getTime();
  const wait = Math.max(limits.login.wait(key, t), limits.loginId.wait(domainId, t));
  if (wait) {
    try {
      await cgs.audit({ domainId, outcome: "rate_limited", ...who });
    } catch (e) {
      console.error(`CGSAuth audit failed (rate_limited): ${e instanceof Error ? e.message : "unknown error"}`);
    }
    return { status: 429, error: busyText(wait) };
  }
  limits.login.hit(key, t);
  limits.loginId.hit(domainId, t);

  // Someone on neither list who would not get onto the floor is refused before CGSAuth is asked, so a guess at an
  // off-floor ID never counts towards that account's lockout or writes an audit row. The check after the password
  // still runs: the floor can change while CGSAuth answers.
  const listed = deps.lists.admins.has(domainId) || deps.lists.seniors.has(domainId);
  if (!listed) {
    const before = identifyAcross(deps.floors(), domainId, deps.lists);
    if (before === "starting") return { status: 503, error: STARTING_TEXT };
    if (!before) return { status: 404, error: UNKNOWN_TEXT };
  }

  try {
    const password = typeof body.password === "string" ? body.password : "";
    const r = await verifyPassword(cgs, domainId, password, who, now);
    if (!r.ok) {
      switch (r.reason) {
        case "unknown": return { status: 404, error: UNKNOWN_TEXT };
        case "wrong": return { status: 401, error: WRONG_TEXT };
        case "locked": return { status: 423, error: lockedText(r.minutes ?? 1) };
        case "temporary": return { status: 403, error: TEMPORARY_TEXT };
      }
    }
    const id = identifyAcross(deps.floors(), domainId, deps.lists);
    if (id === "starting") return { status: 503, error: STARTING_TEXT };
    if (!id) return { status: 404, error: UNKNOWN_TEXT };
    const home = id.find(r => r.org === defaultOrg(id))!;

    const cookie = newSessionValue();
    const session: SessionRow = {
      hash: hashSession(cookie),
      domainId,
      name: `${r.associate.firstName} ${r.associate.lastName}`.trim(),
      createdAt: now,
      checkedAt: now,
      expiresAt: new Date(t + SESSION_MAX_AGE * 1000),
      pwdChangedAt: r.passwordChangedAt,
      floor: null,
      ...who,
    };
    await deps.store.createSession(session);
    limits.login.clear(key);
    limits.loginId.clear(domainId);
    return { status: 200, next: landingFor(body.next, home.role), session, cookie };
  } catch (e) {
    return unavailable("login", e);
  }
}
