# CGSAuth Sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the shared-password wall and free "View as" with a two-step Domain ID + CGSAuth password sign-in, a server-side session, and roles worked out from the floor on every request.

**Architecture:** CGSAuth (MongoDB) is reached only through a small `CgsAuth` interface (real one on the `mongodb` driver, fake in tests). Password checking, lockout and audit live in `lib/server/auth/`. Sessions are rows in a new `app_session` table, reached through new methods on the existing `Store` (PostgreSQL and memory). `readSession()` turns the `rtm_session` cookie into `{ sid, me, view }`; `authorize()` carries `me` (the signed-in person and their real role) alongside `view` (what they are looking as).

**Tech Stack:** Next 16 (route handlers, `proxy.ts`), TypeScript, Kysely + PostgreSQL, `mongodb` driver, `bcryptjs`, Vitest, Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-02-cgsauth-sign-in-design.md` (read it first; this plan argues from it).

## Global Constraints

- Read `node_modules/next/dist/docs/` before touching `proxy.ts`, `cookies()` or route handlers (AGENTS.md).
- Repository is public: no real Domain IDs, names or URIs in code, tests or docs; examples use `AG12345`. Never commit `docs/inactive-queue-members.csv` or `.env.local`.
- Commits: Conventional Commits, authored as the repo owner, **no co-author trailer** (BACKLOG §7).
- Domain ID rule (cgsone `domainIdSchema`): trim, upper-case, must match `/^[A-Z]{2}\d{5}$/`.
- Lockout (shared with cgsone): 10 consecutive wrong passwords → `lockedUntil = now + 15 min`, count reset. Success sets `passwordFailures: 0, lockedUntil: null, otpFailures: 0, otpLockedUntil: null`.
- Audit outcomes (cgsone `LOGIN_OUTCOME`): `success`, `bad_password`, `password_locked`, `rate_limited`; rows carry `method: "password"`, `channel: null`, `app: "rtm"`. Audit writes are best effort: a failed write is logged, never fails sign-in.
- Session: cookie `rtm_session`, 32 random bytes base64url, HttpOnly, SameSite=Lax, Secure behind HTTPS, Path=/, 12 h fixed. Only its SHA-256 is stored. CGSAuth re-check at most every 5 min; fail open.
- Never log, store or return a password or hash. Only `loginthrottles` and `loginauditlogs` are written in CGSAuth.
- `/api/desktop/*` is untouched and stays open in `proxy.ts`.
- Exact user-facing text (copy verbatim):
  - unknown: `We could not find that Domain ID. Check it and try again.`
  - wrong password: `Incorrect password. After 10 failed attempts your account locks for 15 minutes.`
  - locked: `Too many wrong passwords. Try again in N minute(s).`
  - temporary: `Your password is temporary. Change it in CGS One App, then sign in here.`
  - starting: `The console is starting. Try again in a minute.`
  - no floor access: `You do not have access to this floor.`
  - CGSAuth down/unset: `Sign-in is unavailable right now. Try again shortly.`

## Review Focus

1. **A Domain ID typed in lower case, with spaces, or pasted with a trailing newline** should be accepted as the same ID. Pinned in Task 2 (`normalizeDomainId`) and Task 11 (paste into the boxes).
2. **CGSAuth unreachable** during sign-in should answer 503 within a few seconds, and people already signed in must stay in. Pinned in Task 3 (timeouts) and Task 6 (re-check fails open).
3. **An Admin viewing as a Team Lead** must still be able to switch back and stay Admin for "View as". Pinned in Task 8 (`POST /api/session` checks `me.role`).
4. **A Manager running a private replay** keeps Manager rights. Pinned in Task 6 (`identify` uses the on-screen floor, not `runtimeFor(sid)`).
5. **A shared floor PC:** after sign-out, the next person must not inherit the previous person's "View as" choice or desktop alerts. Pinned in Task 7 (login and logout clear `rtm_view`) and Task 10 (logout deletes that session's subscriptions).

---

## File map

| File | Responsibility |
| --- | --- |
| `lib/server/auth/domainId.ts` | Normalise a Domain ID |
| `lib/engine/identity.ts` | Role rules 1–4: Domain ID + floor + lists → `Identity` |
| `lib/server/auth/cgsauth.ts` | `CgsAuth` interface + Mongo implementation + `cgsAuth()` singleton |
| `lib/server/auth/password.ts` | `verifyPassword()`: lockout, bcrypt, temp password, audit |
| `lib/server/auth/limits.ts` | In-memory rate limiter (per key + global) |
| `lib/server/auth/login.ts` | `checkDomainId()` and `signIn()`, the logic behind the routes |
| `lib/server/auth/sessions.ts` | Cookie value, hashing, re-check rule |
| `lib/server/session.ts` | `readSession()`, `writeView()` rewritten |
| `lib/server/gate.ts` | Shrinks to `safeNext()` only (rename file to `lib/server/next.ts`) |
| `lib/db/migrations/1794190000000_sign_in.ts` | `app_session`, `audit_event.actor_domain_id`, `push_subscription.domain_id` + `session_hash` |
| `app/api/login/check/route.ts`, `app/api/login/route.ts`, `app/api/logout/route.ts` | Thin routes |
| `components/chrome/SignIn.tsx`, `components/chrome/DomainIdBoxes.tsx` | The screen |

---

### Task 1: Dependencies and settings

**Files:**
- Modify: `package.json`, `lib/env.ts`, `lib/env.test.ts`, `.env.example`

**Interfaces:**
- Produces: `env().MONGODB_URI_CGSAUTH?: string`, `env().RTM_ADMIN_IDS?: string`, `env().RTM_SENIOR_IDS?: string`, `env().NEXT_PUBLIC_SUPPORT_URL?: string`; helper `idList(raw?: string): Set<string>` exported from `lib/env.ts` (comma-split, each through `normalizeDomainId`-equivalent trim+upper, invalid entries dropped).

- [ ] **Step 1:** `npm install mongodb bcryptjs` and `npm install -D @types/bcryptjs` with exact versions pinned (no `^`), matching how `kysely`/`pg`/`zod` are pinned. Run `npm audit` and note any new advisory.
- [ ] **Step 2: Failing tests** in `lib/env.test.ts`:
  - `paths({ ...BASE, MONGODB_URI_CGSAUTH: "not-a-uri" })` → `["MONGODB_URI_CGSAUTH"]`; `"mongodb+srv://u:p@h/db"` and `"mongodb://u:p@h1,h2/db"` → `[]`.
  - `paths({ ...BASE, RTM_ADMIN_IDS: "AG12345, ag54321" })` → `[]`; `idList("AG12345, ag54321,bad")` → `Set {"AG12345","AG54321"}`.
  - `paths({ ...BASE, NEXT_PUBLIC_SUPPORT_URL: "javascript:alert(1)" })` → `["NEXT_PUBLIC_SUPPORT_URL"]`; `https://…` and `mailto:…` → `[]`.
  - `RTM_SITE_PASSWORD` is **not** removed in this task (Task 7 removes it with the wall).
- [ ] **Step 3:** Run `npx vitest run lib/env.test.ts` → FAIL.
- [ ] **Step 4:** Add the four fields to the server schema (`MONGODB_URI_CGSAUTH` must start with `mongodb://` or `mongodb+srv://`; empty string is an error, as for other secrets); add `NEXT_PUBLIC_SUPPORT_URL` to `publicSchema` too (`https:` or `mailto:` only). Document all four in `.env.example` with placeholder values only.
- [ ] **Step 5:** `npx vitest run lib/env.test.ts` → PASS; `npm run typecheck` → clean.
- [ ] **Step 6:** Commit `feat(auth): settings and dependencies for CGSAuth sign-in`.

### Task 2: Domain ID and role rules

**Files:**
- Create: `lib/server/auth/domainId.ts`, `lib/engine/identity.ts`, `lib/engine/identity.test.ts`, `lib/server/auth/domainId.test.ts`

**Interfaces:**
- Consumes: `peopleFor`, `Floor` from `lib/engine/scope.ts`; `domainIdOf` from `lib/engine/format.ts`.
- Produces:
  - `normalizeDomainId(raw: unknown): string | null`
  - `interface Identity { role: Role; who: string | null }` (same shape as `View`)
  - `identify(f: Floor | null, domainId: string, lists: { admins: Set<string>; seniors: Set<string> }): Identity | "starting" | null` — `null` = no access; `"starting"` = floor not loaded and not on a list.
  - `floorReady(f: Floor | null): boolean` — true once the floor has at least one agent or person.

- [ ] **Step 1: Failing tests.** `normalizeDomainId`: `" ag12345\n"` → `"AG12345"`; `"AG1234"`, `"A112345"`, `123`, `null` → `null`. `identify` with a test floor where `"Lee, Ann - AG10001"` is an agent whose supervisor is `"Tan, Bo - AG20002"`, whose supervisor is `"Cruz, Cy - AG30003"`:
  - `AG30003` → `{ role: "mgr", who: <Cruz uid> }`; `AG20002` → `tl`; `AG10001` → `agent`.
  - `AG99999` in `admins` → `{ role: "admin", who: null }` even with `f = null`; in `seniors` → `senior`; in both → `admin`.
  - `AG77777` on nobody's list and not on floor → `null`; same with `f = null` → `"starting"`.
  - Two uids carrying `AG20002`, one TL and one agent → `tl`; two agents → the first uid by name order.
- [ ] **Step 2:** `npx vitest run lib/engine/identity.test.ts lib/server/auth/domainId.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Precedence: admins, seniors, then `peopleFor(f,"mgr")`, `peopleFor(f,"tl")`, `f.agents`, matching `domainIdOf(name) === domainId`.
- [ ] **Step 4:** Tests PASS.
- [ ] **Step 5:** Commit `feat(auth): work out a role from a Domain ID and the floor`.

### Task 3: CGSAuth access

**Files:**
- Create: `lib/server/auth/cgsauth.ts`, `lib/server/auth/cgsauth.fake.ts` (test helper, not a test file)

**Interfaces:**
- Produces:
  ```ts
  interface Associate { domainId: string; firstName: string; lastName: string }
  interface Credential { hash: string; passwordChangedAt: Date | null; mustChangePassword: boolean }
  interface Throttle { passwordFailures: number; lockedUntil: Date | null }
  interface LoginEvent { domainId: string; outcome: "success" | "bad_password" | "password_locked" | "rate_limited"; ip: string; userAgent: string }
  interface CgsAuth {
    associate(domainId: string): Promise<Associate | null>;      // active: true, disabled: false only
    credential(domainId: string): Promise<Credential | null>;
    throttle(domainId: string): Promise<Throttle | null>;
    addFailure(domainId: string): Promise<number>;               // $inc passwordFailures, upsert, retry once on duplicate key; returns new count
    lock(domainId: string, until: Date): Promise<void>;          // set lockedUntil, passwordFailures: 0
    clearFailures(domainId: string): Promise<void>;              // the four fields in Global Constraints
    audit(e: LoginEvent): Promise<void>;                         // insert into loginauditlogs with method/channel/app/createdAt
  }
  function cgsAuth(): CgsAuth | null;                            // null while MONGODB_URI_CGSAUTH is unset
  function fakeCgsAuth(seed?: {...}): CgsAuth & { events: LoginEvent[]; throttles: Map<string, Throttle> }
  ```
- [ ] **Step 1:** Before coding, confirm the collection names in the database read-only (e.g. `listCollections` from a throwaway `tsx` script run locally, not committed): expected `associates`, `associatecredentials`, `loginthrottles`, `loginauditlogs`. If they differ, use the real names and note it in the spec.
- [ ] **Step 2:** Implement the Mongo version: one `MongoClient` cached on `globalThis` (`maxPoolSize: 5`, `serverSelectionTimeoutMS: 4000`, `connectTimeoutMS: 4000`), database from the URI's path. Project only the fields above; never select more of the credential than `password`, `passwordChangedAt`, `mustChangePassword`. Implement the fake with in-memory maps (it is used by Tasks 4, 7).
- [ ] **Step 3:** `npm run typecheck` → clean. (No unit test for the Mongo class: it is exercised in Task 11's browser check.)
- [ ] **Step 4:** Commit `feat(auth): read CGSAuth and share its lockout and audit`.

### Task 4: Password check

**Files:**
- Create: `lib/server/auth/password.ts`, `lib/server/auth/password.test.ts`

**Interfaces:**
- Consumes: `CgsAuth`, `fakeCgsAuth` (Task 3).
- Produces: `verifyPassword(cgs: CgsAuth, domainId: string, password: string, meta: { ip: string; userAgent: string }, now?: Date): Promise<PasswordResult>` where
  `type PasswordResult = { ok: true; associate: Associate; passwordChangedAt: Date | null } | { ok: false; reason: "unknown" | "wrong" | "locked" | "temporary"; minutes?: number }`.
  Constants `MAX_FAILURES = 10`, `LOCK_MS = 15 * 60_000` with a comment naming cgsone's `lib/auth/loginOtpRules.js`.

- [ ] **Step 1: Failing tests** (fake CGSAuth, bcrypt hash of `"right-pass"` made in the test with cost 4):
  - right password → `ok`, one `success` event, throttle cleared.
  - wrong password → `{ ok:false, reason:"wrong" }`, one `bad_password` event, `passwordFailures` 1.
  - 10th wrong in a row → `{ reason:"locked", minutes: 15 }`, `lockedUntil` = now+15 min, count 0.
  - while `lockedUntil` is in the future → `{ reason:"locked", minutes: ceil(left) }`, one `password_locked` event, the password is not compared (as in cgsone), and the count does not change.
  - no credential → `{ reason:"unknown" }`, no event, and `bcrypt.compare` was still called once (spy) against the dummy hash.
  - associate inactive (fake returns null) with a valid password → `unknown`.
  - `mustChangePassword` with right password → `{ reason:"temporary" }`, no `success` event, throttle cleared.
  - `audit` throwing → result unchanged.
- [ ] **Step 2:** `npx vitest run lib/server/auth/password.test.ts` → FAIL.
- [ ] **Step 3:** Implement, following cgsone's `authorizeWithPassword` order: credential → lock check → bcrypt (dummy hash `$2a$10$AUPN2PR4rIjPzY3cqxIxuOi8KkGa2wMa0F09U2znbJidfxh/12ju.` when none) → failure counting → associate → temp check → clear + success audit.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(auth): check passwords against CGSAuth with the shared lockout`.

### Task 5: Sessions table and store methods

**Files:**
- Create: `lib/db/migrations/1794190000000_sign_in.ts`
- Modify: `lib/db/schema.ts` (regenerate with `npm run db:types`), `lib/store/store.ts`, `lib/store/postgres.ts`, `lib/store/memory.ts`, `lib/store/postgres.integration.test.ts`

**Interfaces:**
- Produces on `Store`:
  ```ts
  interface SessionRow { hash: string; domainId: string; name: string; createdAt: Date; expiresAt: Date; checkedAt: Date; pwdChangedAt: Date | null; ip: string; userAgent: string }
  createSession(s: SessionRow): Promise<void>;
  readSessionRow(hash: string, now: Date): Promise<SessionRow | null>;   // null when missing or expired
  sessionChecked(hash: string, at: Date): Promise<void>;
  deleteSession(hash: string): Promise<string[]>;                       // returns endpoints of push subscriptions removed with it
  purgeSessions(now: Date): Promise<string[]>;                          // deletes expired sessions and their subscriptions
  ```
  These are awaited directly (not through the write queue).
- Migration (one file, all three changes, with `down`):
  - `app_session(session_hash text PK, domain_id text not null, name text not null, created_at timestamptz not null, expires_at timestamptz not null, checked_at timestamptz not null, pwd_changed_at timestamptz null, ip text not null default '', user_agent text not null default '')`, index on `expires_at`.
  - `audit_event.actor_domain_id text null`.
  - `DELETE FROM push_subscription`, then `push_subscription.domain_id text not null`, `push_subscription.session_hash text null`, index on `session_hash`. (`pwd_changed_at` replaces the spec's "later than `created_at`" comparison with cgsone's stamp comparison: the session ends when CGSAuth's `passwordChangedAt` differs from the one seen at sign-in.)

- [ ] **Step 1: Failing integration tests:** create → read returns the row; read after `expiresAt` → null; `sessionChecked` updates `checkedAt`; `deleteSession` removes it and a push subscription saved with that `session_hash`, returning its endpoint; `purgeSessions` removes only expired ones. Same cases against `memoryStore()` in a new `lib/store/memory.sessions.test.ts`.
- [ ] **Step 2:** `npm run db:up && npm run db:migrate`, then run the integration suite as the repo already does (see README "Tests") → new cases FAIL.
- [ ] **Step 3:** Implement migration, regenerate types, implement both stores.
- [ ] **Step 4:** Migrate up, down, up on the local database; all tests PASS.
- [ ] **Step 5:** Commit `feat(auth): sessions table and store methods`.

### Task 6: Reading the session

**Files:**
- Create: `lib/server/auth/sessions.ts`, `lib/server/auth/sessions.test.ts`
- Modify: `lib/server/session.ts`, `lib/server/guard.ts`, `lib/server/runtime.ts` (export `onScreenFloor(): Floor | null`)

**Interfaces:**
- Consumes: `identify`, `floorReady` (Task 2); `CgsAuth` (Task 3); store session methods (Task 5).
- Produces:
  - `SESSION_COOKIE = "rtm_session"`, `SESSION_MAX_AGE = 12 * 60 * 60`, `RECHECK_MS = 5 * 60_000`
  - `newSessionValue(): string`, `hashSession(value: string): string`, `looksLikeSession(value: string | undefined): boolean` (43-char base64url) — `looksLikeSession` must be edge-safe (no `node:crypto`), it is used by `proxy.ts`.
  - `recheck(cgs: CgsAuth | null, row: SessionRow, now: Date): Promise<"keep" | "end">` — `keep` when `now - checkedAt < RECHECK_MS`, when `cgs` is null, or when CGSAuth throws; `end` when the associate is gone/inactive/disabled or `passwordChangedAt` ≠ `row.pwdChangedAt` (compare as epoch ms, null = null).
  - `interface Me { domainId: string; name: string; role: Role; who: string | null }`
  - `readSession(): Promise<Session | Denied | null>` with `interface Session { sid: string; me: Me; view: View }` and `type Denied = { denied: "starting" | "no-access" }`. `sid` is the session hash.
  - `Ctx` gains `me: Me`; `authorize()` answers 401 for `null`, 503 (starting text) and 403 (no-access text) for `Denied`.

- [ ] **Step 1: Failing tests** for `recheck` (each branch above, fake CGSAuth, fake clock) and for `looksLikeSession`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement `sessions.ts`. Rewrite `readSession()`: cookie → `looksLikeSession` → `store().readSessionRow(hash)` → `recheck` (on `end`: `deleteSession`, return null; on `keep` past the interval: `sessionChecked`) → `identify(onScreenFloor(), …)` → `me`. `view` = `me` unless `me.role === "admin"` and `VIEW_AS` and an `rtm_view` cookie is set, then that cookie's view (as today). `authorize()` still runs `resolveView(rt.engine.S, view)`, so a replay only re-snaps `who`.
- [ ] **Step 4:** PASS; `npm test` and `npm run typecheck` green (existing routes now get `me` through `Ctx`).
- [ ] **Step 5:** Commit `feat(auth): read the signed-in person on every request`.

### Task 7: Sign-in and sign-out routes; the wall comes down

**Files:**
- Create: `lib/server/auth/limits.ts`, `lib/server/auth/limits.test.ts`, `lib/server/auth/login.ts`, `lib/server/auth/login.test.ts`, `app/api/login/check/route.ts`, `app/api/login/route.ts`, `app/api/logout/route.ts`
- Modify: `proxy.ts`, `lib/env.ts` (remove `RTM_SITE_PASSWORD` + its tests), `.env.example`
- Delete: `app/api/unlock/route.ts`, `components/chrome/LockScreen.tsx`; `lib/server/gate.ts` → `lib/server/next.ts` keeping only `safeNext` (and its tests, if any, move with it)

**Interfaces:**
- Consumes: Tasks 2–6.
- Produces:
  - `limiter(max: number, globalMax: number, windowMs: number)` returning `{ wait(key: string, now?): number; hit(key: string, now?): void; clear(key: string): void }` (seconds to wait; same counting as today's gate).
  - `checkDomainId(deps: LoginDeps, raw: unknown, ip: string): Promise<{ status: 200; domainId: string; initials: string } | { status: 404 | 429 | 503; error: string }>`
  - `signIn(deps: LoginDeps, body: { domainId: unknown; password: unknown; next?: unknown }, meta: { ip: string; userAgent: string; now?: Date }): Promise<{ status: 200; next: string; session: SessionRow; cookie: string } | { status: 401 | 403 | 404 | 423 | 429 | 503; error: string }>`
  - `interface LoginDeps { cgs: CgsAuth | null; floor: () => Floor | null; lists: { admins: Set<string>; seniors: Set<string> }; store: Pick<Store, "createSession"> }`
  - Limits: check 30/min per `ip|domainId`, 300/min global; login 10/min per `ip|domainId` (a `rate_limited` audit row on refusal). Client IP = right-most `X-Forwarded-For` entry, else `"local"`.

- [ ] **Step 1: Failing tests** for `limiter` (per-key, global, window expiry) and for `login.ts` with the fake CGSAuth and a test floor:
  - check: bad format → 404 unknown text; associate with credential on floor → 200 with `initials: "AL"`; associate not on floor and not listed → 404 same text; floor `null` and not listed → 503 starting text; `cgs` null → 503 unavailable text; 31st call in a minute → 429.
  - signIn: right password → 200, `next` via `safeNext`, session `expiresAt` = now + 12 h, `pwdChangedAt` copied; wrong → 401 wrong text; locked → 423 with minutes; temporary → 403 temporary text; right password but no longer on floor → 404; 11th call → 429 and a `rate_limited` event; a Mongo error → 503.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement `limits.ts`, `login.ts`, then the three routes (thin: parse, call, set/clear cookies, `Response.json`). Login and logout both delete `rtm_view`. Logout: `deleteSession(hash)` then remove the returned endpoints from the in-memory push map (Task 10 exports `forgetSubscriptions(endpoints: string[])`; until then call nothing). Schedule `purgeSessions` at start-up and hourly next to the store boot in `lib/server/store.ts`.
- [ ] **Step 4:** `proxy.ts`: pass when `looksLikeSession(cookie)`; always pass `/`, `/api/login`, `/api/login/check`, `/api/desktop/*`; else 401 JSON for `/api/*` (`Not signed in.`) or redirect to `/?next=…` as today. Remove `RTM_SITE_PASSWORD`, `/api/unlock`, `LockScreen`; `app/page.tsx` temporarily renders a plain placeholder until Task 11.
- [ ] **Step 5:** `npm test`, `npm run typecheck`, `npm run lint` green.
- [ ] **Step 6:** Commit `feat(auth): sign-in and sign-out replace the password wall`.

### Task 8: "View as" for Admins only

**Files:**
- Modify: `app/api/session/route.ts`, `app/api/session/states/route.ts`, `lib/server/snapshot.ts`, `app/api/demo/cue/route.ts`, `lib/client/store.ts` (add `me` to client state), `lib/types.ts` (`InitMsg.me`)

**Interfaces:**
- Consumes: `Ctx.me` (Task 6).
- Produces: `canViewAs(me: Me): boolean` = `VIEW_AS && me.role === "admin"` in `lib/server/session.ts`; `initMsg(rt, view, me, sent?)` sends `me: { name, domainId, role }` and `people` only when `canViewAs(me)`; `canCue(...)` gets `canViewAs(me)` in place of `VIEW_AS`.

- [ ] **Step 1: Failing test** in `lib/server/snapshot.test.ts` (create if absent): `initMsg` for an agent `me` has `people: null`; for an admin `me` with `VIEW_AS` on has a directory, **also when `view.role` is `"tl"`**.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement. `POST /api/session` and `/api/session/states`: 403 `Only an Admin can use View as.` unless `canViewAs(ctx.me)`. Update every `initMsg` call site.
- [ ] **Step 4:** PASS; full suite green.
- [ ] **Step 5:** Commit `feat(auth): View as is for signed-in Admins only`.

### Task 9: Audit names the signed-in person

**Files:**
- Modify: `lib/types.ts` (`Actor`), `lib/store/floor.ts` (`actor()`), `lib/store/store.ts` + `lib/store/postgres.ts` + `lib/store/memory.ts` signatures, every caller that passes `ctx.view` as `by`, `lib/store/postgres.integration.test.ts`

**Interfaces:**
- Produces: `type Actor = View & { domainId: string | null }`; `actorOf(ctx: Ctx): Actor` in `lib/server/guard.ts` (`{ ...ctx.view, domainId: ctx.me.domainId }`); `actor(by)` returns `{ actor_id, actor_role, actor_domain_id: by?.domainId ?? null }`. Store methods that take `by: View | null` now take `by: Actor | null`.

- [ ] **Step 1: Failing integration test:** a rule change by `{ role: "tl", who: "tl1", domainId: "AG99999" }` writes `actor_role 'tl'`, `actor_id 'tl1'`, `actor_domain_id 'AG99999'`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement; replace `ctx.view` with `actorOf(ctx)` at each `by` call site (`grep -rn "ctx.view" app/api`).
- [ ] **Step 4:** PASS; typecheck green.
- [ ] **Step 5:** Commit `feat(auth): audit records the signed-in Domain ID`.

### Task 10: Desktop alerts follow the signed-in person

**Files:**
- Modify: `lib/server/push.ts`, `app/api/push/route.ts`, `lib/store/store.ts` (`SavedSubscription`: `domainId`, `sessionHash` replace `view`), `lib/store/postgres.ts`, `lib/store/memory.ts`, `lib/server/push.test.ts` (create if absent), `app/api/logout/route.ts`

**Interfaces:**
- Consumes: `identify` (Task 2), `Ctx.me`/`sid` (Task 6).
- Produces: `saveSubscription(me: Me, sessionHash: string, sub, userAgent?)`; `forgetSubscriptions(endpoints: string[]): void`; `pushBatch(S, batch, log)` works out each entry's view with `identify(S, entry.domainId, lists)` and skips entries that get `null` or `"starting"`. The notification log's `who`/`role` come from that view.

- [ ] **Step 1: Failing tests:** a subscription saved for an agent's Domain ID receives that agent's nudge and not another agent's; one saved for an Admin Domain ID (in `admins`) receives a floor toast; after `forgetSubscriptions([endpoint])` nothing is sent. Stub `webpush.sendNotification`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement; remove the `TODO(SSO)`. Wire `forgetSubscriptions` into logout and into the hourly `purgeSessions`.
- [ ] **Step 4:** PASS; full suite green.
- [ ] **Step 5:** Commit `feat(push): desktop alerts follow the signed-in person`.

### Task 11: The sign-in screen

**Files:**
- Create: `components/chrome/SignIn.tsx`, `components/chrome/DomainIdBoxes.tsx`
- Modify: `app/page.tsx`, `lib/client/api.ts` (`checkDomainId`, `signIn`, `signOut`), `components/chrome/ContextBar.tsx` (name + Sign out), `components/chrome/DevBar.tsx` (render only when `people` is sent, as now)

**Interfaces:**
- Consumes: the three routes (Task 7), `InitMsg.me` (Task 8).
- Produces: `DomainIdBoxes({ value, onChange, error, disabled })` — 7 boxes, `value: string`.

- [ ] **Step 1:** `app/page.tsx`: a valid session (`readSession()` returns a `Session`) redirects to `safeNext(next)`, else to the first tab of `PERMS[me.role].tabs` when `next` is absent; otherwise render `<SignIn next={target} supportUrl={env().NEXT_PUBLIC_SUPPORT_URL} />`.
- [ ] **Step 2:** Build the screen to the Figma frames and the spec's "The screen" section: two-column desktop, header-bar mobile (below `md`), logos from `public/assets/logos` via the existing `LogoLockup` components, colours from `app/globals.css` tokens. Behaviour exactly as the spec lists: boxes (type-advance, Backspace-back, paste fills and normalises, upper-case, `n/7`, placeholders `AG12345`, hint → `Looks good.`, hidden `autocomplete="username"` input), Continue disabled until 7; step 2 card with initials and **Change**; password with Show/Hide, `autocomplete="current-password"`, amber `Caps Lock is on.` via `getModifierState("CapsLock")`; red states with the exact error texts; support link only when `supportUrl` is set.
- [ ] **Step 3:** ContextBar: signed-in name and a **Sign out** button (`POST /api/logout`, unsubscribe this browser's push first, then `location.assign("/")`). When the stream or any API call answers 403 with the no-access text or 503 with the starting text, the console shell shows that text full-page with a **Sign out** button (403) or retries every 15 s (503), instead of the floor.
- [ ] **Step 4: Browser check** (`npm run dev`, simulator feed, local `.env.local` with your own Domain ID in `RTM_ADMIN_IDS`): desktop and 400 px widths; unknown ID error; wrong password error (then confirm on the cgsone side the failure counts are shared — sign in successfully to clear them); Show/Hide; Caps Lock; paste ` ag12345 `; Change; sign out returns to `/` and the next sign-in has no View-as leftover. Take screenshots of both steps and both errors for the PR.
- [ ] **Step 5:** `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` all green.
- [ ] **Step 6:** Commit `feat(auth): sign-in screen from the Figma design`.

### Task 12: Docs

**Files:**
- Modify: `README.md`, `docs/BACKLOG.md`, `docs/src/backend-guide.html`, `docs/RTM_Console_Backend_Guide.pdf` (rebuilt), `.env.example`

- [ ] **Step 1:** README: env table (add the four, drop `RTM_SITE_PASSWORD`, reword `NEXT_PUBLIC_VIEW_AS`), "Password wall" → "Sign-in", API table (`/api/login/check`, `/api/login`, `/api/logout`; drop `/unlock`), the "To wire SSO" paragraph removed.
- [ ] **Step 2:** BACKLOG: item 2 to Done with what is left (CSRF beyond SameSite, a screen for the Admin/Senior lists, CGSPH egress to Atlas and the production URI); item 23 to Done; item 19's `TODO(SSO)` note closed; "Where things stand" updated.
- [ ] **Step 3:** Backend guide env table and known gaps; `python docs/build_pdf.py backend` (from Bash).
- [ ] **Step 4:** Commit `docs: CGSAuth sign-in`.

---

## Done when

`npm test`, the PostgreSQL integration suite, `npm run typecheck`, `npm run lint` and `npm run build` pass; the Task 11 browser check passes on desktop and mobile widths; the migration runs up, down and up; and the branch's PR description lists the deploy steps (set `MONGODB_URI_CGSAUTH` to the production CGSAuth, `RTM_ADMIN_IDS`, `RTM_SENIOR_IDS`, open egress to Atlas, run the migration, remove `RTM_SITE_PASSWORD`).
