# A Floor per Person Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single server-wide floor with a per-session floor choice, so nobody's console, role or desktop alerts change because someone else chose a floor.

**Architecture:** Every org that has a Genesys token runs all the time (started at boot, one at a time). A session stores its floor choice (`app_session.floor`); each request resolves its runtime as replay → the session's private simulator/demo → its chosen (or default) org. Identity is worked out across every org floor; desktop alerts and the desktop app read every org floor.

**Tech Stack:** Next 16, TypeScript, Kysely + PostgreSQL, Vitest, Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-02-floor-per-person-design.md` (sections 1–8 are binding).

## Global Constraints

- Branch `feat/floor-per-person`, stacked on `perf/stream-cost` (PR #65) and `feat/cgsauth-sign-in` (PR #64). Conventional Commits, no co-author trailer. Never commit `docs/inactive-queue-members.csv`.
- Orgs: `ORGS` in `lib/orgs.ts` — `commercial` (Anthem Commercial, US East), `gbd` (Anthem GBD, US West), `specialty` (Anthem Specialty, US West); ties broken in this order.
- Default org: highest role on any org, **Manager > Team Lead > agent**; Admins and Senior Leaders (from `RTM_ADMIN_IDS` / `RTM_SENIOR_IDS`) may view every org, default = their stored choice else `commercial`.
- Only orgs **with a token** are started, staggered; an org without a token is "Not connected" and costs nothing.
- Simulator and demo: only for the **real** role `admin`; private to the session; capped `MAX_PRIVATE_FLOORS = 4`, oldest evicted; save nothing; own numbering; never send desktop alerts.
- Texts (verbatim): `NO_ACCESS_TEXT` and `STARTING_TEXT` as today (`lib/server/auth/sessions.ts`); switcher label "Not connected".
- Audit action for a choice: `floor.choose`. `POST /api/feed` is removed; `POST /api/floor` replaces it.
- No PostgreSQL in this environment: integration tests are written and skip; `lib/db/schema.ts` is hand-edited (regenerate later).
- The stream equivalence test (`lib/server/streamEquivalence.test.ts`) must keep passing.

## Review Focus

1. **A person on two orgs with different roles** (Team Lead on GBD, agent on Specialty): their role and scoping on each floor are that floor's, not the highest one everywhere. Pinned in Task 3 (`role follows the floor being viewed`).
2. **A replay running when the person switches org:** the replay still wins until exited. Pinned in Task 3 (`a replay wins over the chosen floor`).
3. **A chosen org that no longer has the person** (they left that floor): falls back to the default org, the stored choice is kept, and comes back if they reappear. Pinned in Task 3.
4. **A token saved while the server runs:** that org starts and its people get in without a restart. Pinned in Task 6.
5. **Two Admins with simulators:** one's simulator never changes the other's console; sign-out stops it. Pinned in Task 2 and Task 5.

---

## File map

| File | Responsibility |
| --- | --- |
| `lib/engine/identity.ts` | `identifyAcross`, `defaultOrg` (pure) |
| `lib/server/runtime.ts` | Org runtimes started for connected orgs (staggered), private floors per session, `runtimeFor(sid, floor)`; old shared-floor API removed in Task 5 |
| `lib/server/floor.ts` (new) | Session floor choice: `FloorChoice`, resolve and validate a choice, per-session floor-change watchers |
| `lib/server/auth/sessions.ts`, `lib/server/session.ts`, `lib/server/guard.ts` | Session carries `floor` and `orgs`; `me` is per viewed floor |
| `lib/db/migrations/1794190000002_session_floor.ts` | `app_session.floor` |
| `app/api/floor/route.ts` (new) | Choose a floor (replaces `app/api/feed/route.ts`) |
| `components/chrome/FloorSwitcher.tsx` (new) | The header switcher |

---

### Task 1: Who someone is, across orgs

**Files:** Modify `lib/engine/identity.ts`; Test `lib/engine/identity.test.ts`.

**Interfaces:**
- Produces: `interface OrgRole { org: OrgId; role: Role; who: string | null }`; `identifyAcross(floors: { org: OrgId; floor: Floor | null }[], domainId: string, lists: { admins: Set<string>; seniors: Set<string> }): OrgRole[] | "starting" | null`; `defaultOrg(roles: OrgRole[]): OrgId`.
- Rules: listed (admin beats senior) → one `OrgRole` per org in `ORGS` (all three, connected or not) with that role and `who: null`. Otherwise for each floor where `floorReady(floor)` and `identify(floor, …)` gives a role → `{ org, role, who }`. None found: `"starting"` if any given floor is `null` or not ready, else `null`. `floors` lists only connected orgs.

- [ ] **Step 1: Failing tests** (two small test floors, as in the existing identity tests): Team Lead on `gbd` and agent on `specialty` → both returned, `defaultOrg` = `gbd`; agent on both → `defaultOrg` = `gbd` (ORGS order); listed admin with `floors: []` → three entries `{ role: "admin", who: null }`; nobody on two ready floors → `null`; nobody, one floor `null` → `"starting"`; Manager on `specialty` beats Team Lead on `commercial` → `specialty`.
- [ ] **Step 2:** `npx vitest run lib/engine/identity.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; `npm test`, typecheck, lint green.
- [ ] **Step 5:** Commit `feat(identity): who someone is on every org's floor`.

### Task 2: Every connected org runs; private floors per session

**Files:** Modify `lib/server/runtime.ts`, `lib/server/store.ts` (boot hook) or `instrumentation-node.ts`; Test `lib/server/runtime.test.ts` (create; inject the runtime factory).

**Interfaces (new, alongside the old API, which Task 5 removes):**
- `connectedOrgs(): OrgId[]` — orgs with a Genesys token (`genesysToken(org)` / env tokens).
- `orgRuntime(org: OrgId): Runtime | undefined` — the running floor, if started.
- `orgFloors(): { org: OrgId; floor: Floor | null }[]` — for each connected org, its engine state or `null` when not started.
- `startConnectedOrgs(opts?: { rosterTimeoutMs?: number }): Promise<void>` — starts each connected org one after another; the next starts when the previous has a roster (`S.rosterRev > 0`) or after `rosterTimeoutMs` (default `180_000`). Every org runtime subscribes `pushBatch(rt.engine.S, batch, true)` (the `onScreen() === rt` guard is not used for org runtimes).
- `startOrg(org: OrgId): Runtime` — idempotent; used by boot and the token route.
- `privateFloor(sid: string, kind: "sim" | "demo"): Runtime` — create or reuse; capped `MAX_PRIVATE_FLOORS = 4` (oldest stopped); never subscribed to push; uses its own counters (not `sharedIncidents` / `instanceSeq`).
- `hasPrivateFloor(sid: string, kind: "sim" | "demo"): boolean`; `dropPrivateFloors(sid: string): void`.
- `runtimeFor(sid: string, floor: FloorChoice): Runtime | null` — replay for `sid` → `privateFloor` if `floor` is sim/demo and it exists → `orgRuntime(floor)` → `null`.
- `publishAll()` also publishes private floors.

- [ ] **Step 1: Failing tests** with an injected fake org runtime factory (expose `__setRuntimeFactoryForTests`): `startConnectedOrgs` starts only orgs with a token, in ORGS order, the second only after the first reports a roster (fake timers), and after the time-out if it never does; `startOrg` twice returns the same runtime; `privateFloor` for two sids gives two runtimes and a 5th evicts the oldest (stopped); `dropPrivateFloors` stops them; `runtimeFor` precedence (replay → private → org → null); a private floor's batch never reaches `pushBatch` (spy).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; call `startConnectedOrgs()` (not awaited) after `boot()` in `instrumentation-node.ts`.
- [ ] **Step 4:** PASS; `npm test`, typecheck, lint green (old callers still work).
- [ ] **Step 5:** Commit `feat(runtime): run every connected org, and private floors per session`.

### Task 3: The session's floor

**Files:** Create `lib/server/floor.ts`, `lib/db/migrations/1794190000002_session_floor.ts`; Modify `lib/db/schema.ts`, `lib/store/store.ts`, `lib/store/postgres.ts`, `lib/store/memory.ts`, `lib/server/auth/sessions.ts`, `lib/server/session.ts`, `lib/server/guard.ts`; Tests `lib/server/floor.test.ts`, `lib/server/auth/sessions.test.ts`, `lib/store/memory.sessions.test.ts`, `lib/store/postgres.integration.test.ts`.

**Interfaces:**
- `type FloorChoice = OrgId | "sim" | "demo"` (in `lib/server/floor.ts`).
- `SessionRow.floor: FloorChoice | null`; store `setSessionFloor(hash: string, floor: FloorChoice | null): Promise<void>`. Migration: `app_session.floor text null`.
- `resolveFloor(stored: FloorChoice | null, roles: OrgRole[], realRole: Role, privateExists: (k: "sim" | "demo") => boolean): { floor: FloorChoice; reset: boolean }` — sim/demo kept only if `realRole === "admin"` and it exists (else default org, `reset: true`); an org kept if it is in `roles` (else default org, `reset: false`); `null` → default org (listed people: `commercial`).
- `Me` gains `org: OrgId | null` (null on sim/demo); `me.role`/`me.who` are the ones on the viewed org (sim/demo: the listed role, `who: null`).
- `Session` gains `floor: FloorChoice` and `orgs: OrgRole[]`. `ResolveDeps.floor` becomes `floors: { org: OrgId; floor: Floor | null }[]` plus `privateExists`. `resolveSession` uses `identifyAcross`; `reset: true` calls `setSessionFloor(hash, null)`.
- `authorize()` uses `runtimeFor(session.sid, session.floor)`; a `null` runtime → 503 `STARTING_TEXT`.
- `onSessionFloorChange(sid: string, fn: () => void): () => void` and `notifySessionFloor(sid: string): void` in `lib/server/floor.ts` (used in Task 5).

- [ ] **Step 1: Failing tests:** `resolveFloor` cases (allowed org kept; org not in roles → default, `reset: false`; sim for admin with runtime → sim; sim gone → default, `reset: true`; sim for a non-admin → default); `resolveSession`: `role follows the floor being viewed` (TL on gbd / agent on specialty, choice `specialty` → `me.role === "agent"`); listed admin with no floors → `floor: "commercial"`, three orgs; `a replay wins over the chosen floor` (via `runtimeFor`); store tests for `setSessionFloor` (memory; integration written, skipped).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; `readSession()` passes `orgFloors()` and `hasPrivateFloor`.
- [ ] **Step 4:** PASS; `npm test`, typecheck, lint green.
- [ ] **Step 5:** Commit `feat(session): each session keeps its own floor`.

### Task 4: Sign-in across orgs

**Files:** Modify `lib/server/auth/login.ts`, `app/api/login/route.ts`, `app/api/login/check/route.ts`; Test `lib/server/auth/login.test.ts`.

**Interfaces:** `LoginDeps.floor` becomes `floors: () => { org: OrgId; floor: Floor | null }[]`; `checkDomainId` / `signIn` use `identifyAcross` with the spec's rule (in when any ready org has them; 503 starting while any connected org is not ready; else the unknown text). The early "on neither list" check before `verifyPassword` stays, now across orgs.

- [ ] **Step 1: Failing tests:** agent only on `specialty` (ready) signs in while `gbd` is not ready; person on no ready org while `gbd` is `null` → 503 starting; on no org, all ready → 404 unknown; existing tests adapted to `floors`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS + suite green.
- [ ] **Step 5:** Commit `feat(auth): sign-in looks at every org's floor`.

### Task 5: Choosing a floor; the shared floor goes

**Files:** Create `app/api/floor/route.ts`; Delete `app/api/feed/route.ts`; Modify `lib/server/runtime.ts` (remove `registry.source`, `registry.org`, `registry.floors`, `onScreen`, `onScreenFloor`, `identityFloor`, `liveRuntime`, `setFloorSource`, `floorSource`, `activeOrg`, `onFloorChange`, `demoFloor`), `lib/server/store.ts` (`bootActiveOrg`), `lib/store/*` (`activeOrgChanged`, `activeOrg` boot field), `app/api/stream/route.ts`, `lib/server/streamLife.ts` (watch the session's floor), `lib/server/snapshot.ts` (`InitMsg` fields), `lib/types.ts`, `lib/server/auth/logout` route (drop private floors); Tests `lib/server/floor.test.ts`, `lib/server/streamLife.test.ts`, `lib/server/snapshot.test.ts`.

**Interfaces:**
- `POST /api/floor` `{ floor }`: an `OrgId` must be in `session.orgs` (listed: any) else 403 `Not one of your floors.`; `"sim"`/`"demo"` only when `me` real role is admin else 403 `Your role does not allow this action.`; saves with `setSessionFloor`, creates the private floor when needed, audits `floor.choose` (`store().floorChosen(actor, floor, at)`, a new store method writing `audit_event`), calls `notifySessionFloor(sid)`, answers `{ floor, feed, genesysOrg, realNames, cueAgent }`.
- The stream watches `onSessionFloorChange(ctx.sid, …)` with the existing 0–15 s spread (only that session's streams end).
- `InitMsg` gains `floor: FloorChoice` and `orgs: { org: OrgId; role: Role; connected: boolean }[]`; `canSwitchFeed` is replaced by `canPrivateFloors: boolean` (real role admin).
- Sign-out and the session purge call `dropPrivateFloors(sid)`.

- [ ] **Step 1: Failing tests:** `/api/floor` decision logic extracted as `chooseFloor(session, floor)` → allowed / 403 cases above; choosing for session A notifies only A's watchers (B's stream not ended); `initMsg` carries `floor` and `orgs`; streamLife watcher fires on the session's own change only.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement and remove the old API (fix every caller the compiler reports; desktop routes and admin routes temporarily use `orgRuntime(defaultOrg…)` only if Task 6 is not yet done — prefer doing Task 6's call-site changes here if the compiler forces it, and say so).
- [ ] **Step 4:** PASS; `npm test`, typecheck, lint, build green.
- [ ] **Step 5:** Commit `feat(floor): each person chooses their own floor; the shared floor goes`.

### Task 6: Desktop app, tokens, admin routes, imports, demo cue

**Files:** Modify `app/api/desktop/nudges/route.ts`, `app/api/desktop/nudges/[id]/ack/route.ts`, `lib/server/desktop.ts`, `app/api/admin/token/route.ts`, `app/api/admin/queue-map/route.ts`, `lib/server/guard.ts` (`authorizeImport`), `app/api/demo/cue/route.ts`, `lib/server/demo.ts`; Tests `lib/server/desktop.test.ts`, `lib/server/demo.test.ts`.

**Interfaces:**
- `openNudgesAcross(floors: Runtime[], domain: string): DesktopNudge[]` (every org runtime, merged oldest first); `ackNudgeAcross(floors: Runtime[], domain, id, remarks): AckResult` (find by `n` across org runtimes).
- Token route: org defaults to the caller's viewed org (`ctx.me.org ?? "commercial"`); after a token is saved, `startOrg(org)` (or `restartGencloud(org)` if running).
- Queue-map route: unmapped watched teams across every running org.
- `authorizeImport`: refuse when the caller's floor is an org (live Genesys), allow on their private sim/demo.
- Demo cue: uses the caller's private demo runtime; `demoCue` takes the runtime.

- [ ] **Step 1: Failing tests:** an agent on two orgs gets both orgs' open nudges; ack by `n` finds the right org; an id from neither → 404; token saved for an org not running → `startOrg` called (spy); demo cue on session A's demo does not touch session B's.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS + suite green.
- [ ] **Step 5:** Commit `feat(floor): desktop app, tokens and admin tools work per org`.

### Task 7: The switcher

**Files:** Create `components/chrome/FloorSwitcher.tsx`; Modify `components/chrome/ContextBar.tsx`, `components/chrome/DevBar.tsx`, `lib/client/api.ts` (`setFloor(floor: FloorChoice)` replaces `setFeed`), `lib/client/store.ts` (`floor`, `orgs`, `canPrivateFloors` from init).

- [ ] **Step 1:** Switcher per spec section 7: label "Anthem GBD · US West ▾"; entries "<org name> · <region>" with the role on that org; "Not connected" for orgs with `connected: false`; Admins also "Simulator" and "Demo floor"; hidden when the person has one org and is not listed. Choosing calls `api.setFloor`; the stream reconnects by itself.
- [ ] **Step 2:** DevBar's data-source radio uses the same `setFloor`; remove "for everyone" wording.
- [ ] **Step 3:** Browser check (dev server, simulator settings): an Admin switches to the simulator in one browser profile while a second session stays on its org; the second is unaffected. Screenshots for the PR.
- [ ] **Step 4:** typecheck, lint, test, build green.
- [ ] **Step 5:** Commit `feat(floor): org switcher in the header`.

### Task 8: Docs

**Files:** `README.md` (data source / floor sections, API table: `/api/floor` replaces `/api/feed`), `docs/BACKLOG.md` (item 36 → Done with what is left: Genesys limits for three feeds, US West tokens; item 31(b) closed; item 11 note), `docs/src/backend-guide.html` + rebuilt PDF (`python docs/build_pdf.py backend`).

- [ ] **Step 1:** Update; no real Domain IDs or URIs.
- [ ] **Step 2:** Commit `docs: a floor per person`.
