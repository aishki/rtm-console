import type { Floor } from "@/lib/engine/scope";
import { identify } from "@/lib/engine/identity";
import type { SessionRow, Store } from "@/lib/store/store";
import { safeNext } from "../next";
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
  /** The floor roles are worked out from (the on-screen one). */
  floor: () => Floor | null;
  lists: { admins: Set<string>; seniors: Set<string> };
  store: Pick<Store, "createSession">;
}

type Refusal<S extends number> = { status: S; error: string };

const MINUTE = 60_000;
// Per IP + Domain ID. Step 1 also has a total, against working through Domain IDs; step 2 is cgsone's figure, and
// CGSAuth's own lockout stands behind it.
const g = globalThis as typeof globalThis & { __rtmLoginLimits?: { check: ReturnType<typeof limiter>; login: ReturnType<typeof limiter> } };
const limits = (g.__rtmLoginLimits ??= {
  check: limiter(30, 300, MINUTE),
  login: limiter(10, Number.POSITIVE_INFINITY, MINUTE),
});

/** Tests only: forget every count. */
export function resetLimits(): void {
  limits.check.reset();
  limits.login.reset();
}

const initialsOf = (a: { firstName: string; lastName: string }) => `${a.firstName.charAt(0)}${a.lastName.charAt(0)}`.toUpperCase();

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

  let associate, credential;
  try {
    [associate, credential] = await Promise.all([deps.cgs.associate(domainId), deps.cgs.credential(domainId)]);
  } catch (e) {
    return unavailable("check", e);
  }
  if (!associate || !credential) return { status: 404, error: UNKNOWN_TEXT };
  const id = identify(deps.floor(), domainId, deps.lists);
  if (id === "starting") return { status: 503, error: STARTING_TEXT };
  if (!id) return { status: 404, error: UNKNOWN_TEXT };
  return { status: 200, domainId, initials: initialsOf(associate) };
}

/**
 * Step 2: check the password against CGSAuth (its lockout and audit included), then the role rules, then open a
 * session. Returns the cookie value to set; only its hash is stored.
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
  const wait = limits.login.wait(key, t);
  if (wait) {
    try {
      await cgs.audit({ domainId, outcome: "rate_limited", ...who });
    } catch (e) {
      console.error(`CGSAuth audit failed (rate_limited): ${e instanceof Error ? e.message : "unknown error"}`);
    }
    return { status: 429, error: busyText(wait) };
  }
  limits.login.hit(key, t);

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
    const id = identify(deps.floor(), domainId, deps.lists);
    if (id === "starting") return { status: 503, error: STARTING_TEXT };
    if (!id) return { status: 404, error: UNKNOWN_TEXT };

    const cookie = newSessionValue();
    const session: SessionRow = {
      hash: hashSession(cookie),
      domainId,
      name: `${r.associate.firstName} ${r.associate.lastName}`.trim(),
      createdAt: now,
      checkedAt: now,
      expiresAt: new Date(t + SESSION_MAX_AGE * 1000),
      pwdChangedAt: r.passwordChangedAt,
      ...who,
    };
    await deps.store.createSession(session);
    limits.login.clear(key);
    return { status: 200, next: safeNext(body.next), session, cookie };
  } catch (e) {
    return unavailable("login", e);
  }
}
