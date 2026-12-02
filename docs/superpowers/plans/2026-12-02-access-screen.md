# Access Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins and Senior Leaders come from cgsone `CustomGroup` groups `rtmadmins` / `rtmseniors`, managed on an RTM Access screen that logs every change to cgsone's role-grant log first.

**Architecture:** A `CgsOne` interface over the CGSONE database (real Mongo implementation + fake), an in-memory access copy shared by every bundle and refreshed every 60 s and after each change, `accessLists()` reading that copy plus the `RTM_ADMIN_IDS` fallback, Admin-only `/api/access` routes, and an Access tab.

**Tech Stack:** Next 16, TypeScript, `mongodb` driver (already installed), Vitest, Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-02-access-screen-design.md` (including "Builder's calls").

## Global Constraints

- Branch `feat/access-screen`, stacked on `feat/floor-per-person` (PR #66). Conventional Commits, no co-author trailer. Never commit `docs/inactive-queue-members.csv`. Public repo: no real Domain IDs, names or URIs.
- Groups: `rtmadmins` (role `admin`), `rtmseniors` (role `senior`) in collection `customgroups` `{ name, members: string[], createdAt, updatedAt }`.
- Log rows in `rolegrantlogs`: `{ app: "RTM", action: "grant" | "revoke", role: "rtmadmins" | "rtmseniors", targetDomainId, approvedBy, approvedAt, previousRole: null }`.
- Order of a change: active CGSAuth associate check (grant only) → insert log row → `$addToSet` (upsert, `$setOnInsert: { createdAt }`, `$set: { updatedAt }`) or `$pull` of every case spelling. A log failure refuses the change.
- Refresh every `60_000` ms; first read awaited up to `5_000` ms at boot before org floors start; a failed read keeps the last good copy.
- `RTM_ADMIN_IDS`: optional emergency fallback, always Admins, source `"settings"`, cannot be removed on the screen. `RTM_SENIOR_IDS` removed.
- Texts (verbatim): log failure "We could not record this access change, so it was not applied. Please try again."; not an associate "Associate not found"; last Admin "There must always be at least one Admin."; CGSONE unset "Access is managed in server settings until CGS One is connected."
- Only the signed-in **real** role Admin may use `/api/access` (not "View as").
- No PostgreSQL / no real CGSONE here: tests use a fake; say so in reports.

## Review Focus

1. **A member stored in lower case or with spaces** (added by cgsone's own screens): counts as that Admin, and a remove clears it. Pinned in Task 1 (`normalises members on read; pull removes every spelling`).
2. **CGSONE goes down mid-shift:** everyone keeps their access (last good copy). Pinned in Task 2 (`a failed refresh keeps the last good copy`).
3. **Removing the last Admin while the cache is stale** (another Admin was removed a moment ago elsewhere): checked against a fresh read. Pinned in Task 3 (`last-Admin check reads fresh`).
4. **Role checks use the real role:** a Senior Leader, Manager, Team Lead or agent gets 403 on `/api/access`; an Admin who is viewing as a Team Lead can still manage access. Pinned in Task 3 (`refuses non-Admins; uses the real role`).
5. **A remove of a Domain ID that is only in `RTM_ADMIN_IDS`:** refused with 403. Pinned in Task 3.

---

## File map

| File | Responsibility |
| --- | --- |
| `lib/server/auth/cgsone.ts` (new) + `cgsone.fake.ts` | `CgsOne` interface: read groups, grant, revoke, history |
| `lib/server/auth/access.ts` (new) | Shared in-memory copy, refresh timer, `accessLists()` source, guards, `changeAccess()` |
| `lib/server/auth/lists.ts` | `accessLists()` reads the copy + fallback |
| `app/api/access/route.ts` (new) | GET / POST / DELETE |
| `app/(console)/access/page.tsx` (new), `components/access/*` | The Access tab |

---

### Task 1: CGSONE access

**Files:** Create `lib/server/auth/cgsone.ts`, `lib/server/auth/cgsone.fake.ts`, `lib/server/auth/cgsone.test.ts`; Modify `lib/env.ts`, `lib/env.test.ts`, `.env.example`.

**Interfaces:**
- `type AccessRole = "admin" | "senior"`; `GROUP: Record<AccessRole, "rtmadmins" | "rtmseniors">`.
- `interface GrantRow { action: "grant" | "revoke"; role: AccessRole; targetDomainId: string; approvedBy: string; approvedAt: Date }`.
- `interface CgsOne { members(): Promise<{ admins: string[]; seniors: string[] }>; grant(role: AccessRole, domainId: string, by: string): Promise<"granted" | "already">; revoke(role: AccessRole, domainId: string, by: string): Promise<"revoked" | "absent">; history(limit: number): Promise<GrantRow[]> }` — `grant`/`revoke` insert the log row first and throw `AccessLogError` if it fails (no membership write).
- `cgsOne(): CgsOne | null` (null while `MONGODB_URI_CGSONE` is unset); `fakeCgsOne(seed?)` with `logFails`, `down` switches.
- `env().MONGODB_URI_CGSONE` (same rules as `MONGODB_URI_CGSAUTH`: scheme, database named, TLS policy, min length).

- [ ] **Step 1: Failing tests** (fake + a pure helper `normaliseMembers(raw: unknown[]): string[]`): `normalises members on read; pull removes every spelling` (`[" ag12345", "AG12345", 7]` → `["AG12345"]`; revoke `AG12345` removes `ag12345` too in the fake); grant twice → `"already"`; `logFails` → `AccessLogError` and members unchanged; history newest first, `app: "RTM"` only; env cases for `MONGODB_URI_CGSONE` mirroring the CGSAuth ones.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement the Mongo version: one client on `globalThis`, `maxPoolSize: 5`, 4 s timeouts, filters with `$eq`, upsert with `$setOnInsert`/`$set`, retry once on code 11000; revoke `$pull` with `{ $in: [all spellings found] }`. Missing group document → no members. Read-only check of collection names before relying on them (throwaway script outside the repo, print names only), or report them unconfirmed.
- [ ] **Step 4:** PASS; `npm test`, typecheck, lint.
- [ ] **Step 5:** Commit `feat(access): read and change RTM's cgsone groups, logging first`.

### Task 2: The shared access copy

**Files:** Create `lib/server/auth/access.ts`, `lib/server/auth/access.test.ts`; Modify `lib/server/auth/lists.ts`, `lib/env.ts` (remove `RTM_SENIOR_IDS`), `instrumentation-node.ts`, `.env.example`.

**Interfaces:**
- `accessCopy(): { admins: Set<string>; seniors: Set<string>; loadedAt: Date | null }` (on `globalThis`).
- `refreshAccess(cgs: CgsOne | null = cgsOne()): Promise<boolean>` — success replaces the copy; failure logs and keeps it.
- `startAccessRefresh(): Promise<void>` — awaits the first refresh up to `5_000` ms, then a `60_000` ms unref'd interval (guarded against double start).
- `accessLists()` (lists.ts) → `{ admins: copy.admins ∪ fallback, seniors: copy.seniors }`; `fallbackAdmins(): Set<string>` from `RTM_ADMIN_IDS`.

- [ ] **Step 1: Failing tests:** `a failed refresh keeps the last good copy`; fallback Admins always present, before any load too; `startAccessRefresh` waits at most 5 s (fake timers) and starts the interval once.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; `instrumentation-node.ts` awaits `startAccessRefresh()` after `boot()` and before starting org floors. **Step 4:** PASS + suite (fix tests that used `RTM_SENIOR_IDS`).
- [ ] **Step 5:** Commit `feat(access): Admins and Senior Leaders come from cgsone, refreshed every minute`.

### Task 3: Changing access, and the API

**Files:** Modify `lib/server/auth/access.ts`; Create `app/api/access/route.ts`, `lib/server/auth/accessRoute.test.ts` (route logic extracted as functions).

**Interfaces:**
- `changeAccess(op: "grant" | "revoke", role: AccessRole, domainId: unknown, me: Me, deps: { cgs: CgsOne | null; cgsAuth: CgsAuth | null }): Promise<{ status: 200; lists: AccessView } | { status: 400 | 403 | 404 | 409 | 500 | 503; error: string }>`.
- `accessView(deps): Promise<AccessView>` with `AccessView = { admins: Person[]; seniors: Person[]; history: HistoryRow[]; managedIn: "cgsone" | "settings" }`, `Person = { domainId; name: string | null; source: "cgsone" | "settings" }`, history up to 100 rows with names.
- Rules: grant needs an active CGSAuth associate (404 "Associate not found"); already a member → 409; revoke of a fallback Admin → 403; revoke not a member → 404; revoking an Admin when the fresh read leaves zero Admins and no fallback → 409 "There must always be at least one Admin."; `AccessLogError` → 500 with the log-failure text; CGSONE unset → 503 with the unset text; unreachable → 503 `UNAVAILABLE_TEXT`. After a change, `refreshAccess()`.
- Route: `signedIn()`; `session.me.role !== "admin"` → 403 `Your role does not allow this action.`; GET → `accessView`; POST/DELETE body `{ domainId, role }`.

- [ ] **Step 1: Failing tests:** each rule above; `last-Admin check reads fresh` (cache says 2 Admins, fresh read 1 → 409); `refuses non-Admins; uses the real role`; self-removal allowed while another Admin (or a fallback) remains; log failure leaves members unchanged.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS + suite.
- [ ] **Step 5:** Commit `feat(access): add and remove Admins and Senior Leaders, with guards`.

### Task 4: The Access tab

**Files:** Modify `lib/engine/scope.ts` (`PERMS.admin.tabs` + `"access"`), `lib/ui/palette.ts` (`TABS` + `{ id: "access", label: "Access", href: "/access" }`, `TabId`), `lib/types.ts`; Create `app/(console)/access/page.tsx`, `components/access/AccessScreen.tsx`, `lib/client/api.ts` (`access()`, `grantAccess`, `revokeAccess`).

- [ ] **Step 1:** Screen per the spec sketch: "Managed in CGS One" (or "Managed in server settings", read-only) badge; Admins and Senior Leaders lists (name or Domain ID, "From server settings" for fallback rows, Remove for others with an in-page confirm); Add person (Domain ID + role select); History (date, who, granted/revoked, role, whom; `approvedBy` shown by name or ID). Errors inline with the API's text.
- [ ] **Step 2:** Test the pure parts (e.g. history line wording) in `lib/client` or `lib/ui` tests.
- [ ] **Step 3:** typecheck, lint, test, build green. Browser: the tab shows for an Admin only (component-level if sign-in is impossible here; say what was checked).
- [ ] **Step 4:** Commit `feat(access): the Access tab`.

### Task 5: Docs

- [ ] **Step 1:** README (env table: `MONGODB_URI_CGSONE` added, `RTM_SENIOR_IDS` removed, `RTM_ADMIN_IDS` = emergency fallback; Access section; API table), `.env.example`, BACKLOG item 2 leftover (b) → done with what is left (working `MONGODB_URI_CGSONE`, confirm collection names), backend guide + rebuilt PDF (`python docs/build_pdf.py backend`).
- [ ] **Step 2:** Commit `docs: the access screen`.
