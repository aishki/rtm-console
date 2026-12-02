# Stream Cost Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut the per-second cost of every open `/api/stream` so 1,000 signed-in associates fit well inside the 1,000 ms tick, without changing what anyone sees.

**Architecture:** All changes are in `tickMsg()` (`lib/server/snapshot.ts`) and the browser's merge of tick messages. Work every stream repeats is computed once per engine batch and cached in a `WeakMap<Batch, …>` (the pattern `wireCache`/`jsonCache` already use). An equivalence test proves that a console built from deltas equals one built from a fresh snapshot, for every role, before and after each change.

**Tech Stack:** TypeScript, Vitest, the existing SimFeed and engine; `npm run bench:stream` for measurement.

**Spec:** `docs/superpowers/specs/2026-12-02-stream-cost-design.md`

## Global Constraints

- Targets (bench, `--agents 1000 --hours 8 --rounds 60`): **p95 under 100 ms per round** and **under 1 MB/s** (`bytes sent per second` under 1024 KB).
- Baseline to beat: p50 209 ms, p95 444 ms, max 590 ms, 7,844 KB/s, all-at-once first snapshots 537 ms.
- No change to: tick frequency, the rules engine, what each role may see (`lib/engine/scope.ts` rules), toasts and nudges.
- `queues` goes only to roles whose `PERMS[role].tabs` include `"console"` (Admin, Manager, Team Lead).
- Per-batch caches only (keyed by the `Batch` object); nothing that outlives one tick except the per-connection `Sent` record.
- Branch `perf/stream-cost`, stacked on `feat/cgsauth-sign-in` (PR #64). Conventional Commits, no co-author trailer. Never commit `docs/inactive-queue-members.csv`.

## Review Focus

1. **A roster reload mid-stream** (new agents, a team renamed): leaders must get the full `queues`, `org`, `members` again and agents their new span. Pinned in Task 1's equivalence test (`reloads the roster mid-run`).
2. **An instance acknowledged long after it was raised** (old `n`, new `rev`): it must still reach every stream that sees it. Pinned in Task 3 (`an old call-out acked now reaches its viewers`).
3. **An incident that changes status but not count** (Open → Investigating): the fingerprint must change. Pinned in Task 3.
4. **A Team Lead's span changes** (an agent moved to another lead) without a roster revision bump: their agents and incidents must follow. Pinned in Task 1's equivalence test (`people change`), which uses `onPeople`.
5. **A browser that reconnects** must not lose queues it had: `queuesChanged` only ever merges; a fresh snapshot always carries the full `queues`. Pinned in Task 2.

---

## File map

| File | Responsibility |
| --- | --- |
| `lib/client/merge.ts` (new) | Pure `mergeMsg(prev, msg)`: what `apply()` does to state, without zustand |
| `lib/client/store.ts` | `apply()` calls `mergeMsg`; alert sync once per page load |
| `lib/server/snapshot.ts` | `tickMsg()` changes and the per-batch caches |
| `lib/server/tickShared.ts` (new) | The per-batch shared work: changed ledger entries, incident fingerprint, agent indexes |
| `lib/server/streamLife.ts` | Floor-switch end after a random delay |
| `lib/server/streamHarness.ts` (new) | `simFloor()` and `viewsOf()`: one simulated floor for the test and the benchmark |
| `lib/server/streamEquivalence.test.ts` (new) | Deltas-equal-snapshot test for every role |

---

### Task 1: The equivalence test, with the merge as a pure function

**Files:**
- Create: `lib/client/merge.ts`, `lib/server/streamHarness.ts`, `lib/server/streamEquivalence.test.ts`
- Modify: `lib/client/store.ts` (`apply()` uses `mergeMsg`; `mergeLedger`/`mergeAgents` move to merge.ts), `tools/bench/stream-fanout.ts` (uses `simFloor`)

**Interfaces:**
- Produces: `interface ConsoleData` (the stream-fed fields of the client state: `queue, rules, agents, queues, members, leads, unsupervised, severalLobs, viewerName, queueMap, incidents, ledger, org, t, mode, staleFor, agentT, agentsLoading, replay`); `emptyData(): ConsoleData`; `mergeMsg(prev: ConsoleData, msg: StreamMsg): ConsoleData` — exactly today's rules from `apply()` (`lib/client/store.ts:115-123`), including `init` resets.
- Produces (test helper, exported from the test file's sibling `lib/server/streamHarness.ts`): `simFloor(opts: { agents: number; seconds: number; seed: number })` returning `{ rt: Runtime; second(): Batch }` built like `tools/bench/stream-fanout.ts` (SimFeed + engine + deterministic rnd); and `viewsOf(S): View[]` (every agent, TL, Manager, plus `{role:"admin"}` and `{role:"senior"}`). Have the benchmark import `simFloor` from here too, so both share one floor builder.

- [ ] **Step 1: Write the test** `lib/server/streamEquivalence.test.ts`, `describe("a console built from deltas equals a fresh snapshot")`:
  - `it("for every role over 10 minutes")`: `simFloor({ agents: 120, seconds: 1800, seed: 7 })`; open one connection per view (`newSent()`, first `tickMsg(rt, v, null, b0, sent)` merged into `emptyData()`), run 600 seconds calling `tickMsg` per connection per batch and `mergeMsg` each; at the end, for each view compare the merged data with `mergeMsg(emptyData(), tickMsg(rt, v, null, lastBatch, newSent()))` on the fields `agents` (sorted by id), `ledger`, `incidents`, `org`, `queues` (only for console roles; for others compare whatever the snapshot sends), `members`, `leads`. Use `expect(...).toEqual(...)`.
  - `it("reloads the roster mid-run")`: same, but at second 300 call `rt.engine.ingest.onRoster(...)` with one team renamed and 5 agents added.
  - `it("people change")`: at second 300 move one agent to another Team Lead via `rt.engine.ingest.onPeople?.(...)` (or the engine's people setter used by the Gencloud feed); then compare as above.
- [ ] **Step 2:** Run `npx vitest run lib/server/streamEquivalence.test.ts` → PASS on today's code (this is the safety net; if it fails, the failure is a pre-existing bug: stop and report it with the diff of the first mismatching field).
- [ ] **Step 3:** `apply()` in `lib/client/store.ts` uses `mergeMsg` for the data fields (keep toasts, nudges, alerts, `view`/`people`/`me` handling where they are). `npm test`, `npm run typecheck`, `npm run lint` green.
- [ ] **Step 4:** Commit `test(stream): deltas must equal a fresh snapshot for every role`.

### Task 2: `queues` only for console roles, and only what changed

**Files:** Modify `lib/server/snapshot.ts`, `lib/types.ts` (`TickMsg.queuesChanged?: Record<string, QueueCounts>`), `lib/client/merge.ts`. Test: `lib/server/snapshot.test.ts`, `lib/client/merge.test.ts` (new).

**Interfaces:**
- Consumes: `mergeMsg`, the equivalence test (Task 1).
- Produces: `TickMsg.queuesChanged`; `Sent.queueKeys?: Map<string, string>` (per queue, the JSON last sent to this connection).

- [ ] **Step 1: Failing tests:**
  - snapshot.test.ts `it("sends no queues to agents or Senior Leaders")`: `tickMsg(rt, {role:"agent",who:"u-amara"}, null, BATCH).queues` and `.queuesChanged` are `undefined`; same for `{role:"senior",who:null}`.
  - `it("sends a leader all queues on a snapshot, then only those that changed")`: first tick (since null) has `queues` with every key; change one queue's counts in `engine.S.queues`; next tick (since = sinceNow) has no `queues` and `queuesChanged` equal to `{ [thatQueue]: newCounts }`; a tick with no change has neither.
  - `it("resends all queues after a roster reload")`.
  - merge.test.ts `it("merges queuesChanged into the queues it has")` and `it("a snapshot's queues replace what it had")`.
- [ ] **Step 2:** Run them → FAIL.
- [ ] **Step 3:** Implement. Per-queue JSON strings are computed once per batch (extend `jsonCache` with `queueJson: Map<string,string>`); per connection compare against `sent.queueKeys`. A first snapshot or a roster change (`!since || since.rosterRev !== S.rosterRev`) sends the full `queues` and resets `sent.queueKeys`. Update the `queues` doc comment in `lib/types.ts`.
- [ ] **Step 4:** Task 2 tests and the equivalence test PASS; `npm test`, typecheck, lint green.
- [ ] **Step 5:** Commit `perf(stream): queues only for console roles, and only what changed`.

### Task 3: Ledger, incidents and teams worked out once per tick

**Files:** Create `lib/server/tickShared.ts`, `lib/server/tickShared.test.ts`. Modify `lib/server/snapshot.ts`.

**Interfaces:**
- Produces in `tickShared.ts` (all memoised per `Batch` in a `WeakMap`):
  - `changedSince(S: EngineState, b: Batch, rev: number): Instance[]` — ledger entries with `r.rev > rev`, newest first, computed once per `(batch, rev)`.
  - `incidentsPrint(S: EngineState, b: Batch): string` — `JSON.stringify(S.incidents)` once per batch.
- `Sent` gains `incidentsPrint?: string`.
- `tickMsg` changes: when `since` is set, `ledger` = `scopeLedger(S, view, changedSince(S, batch, since.rev))` (never the whole ledger); `incidents` re-scoped and compared only when `incidentsPrint(S, batch) !== sent.incidentsPrint`; `org` re-scoped only when `!since || since.rosterRev !== S.rosterRev` or the people revision changed (use whatever `S` exposes for `onPeople`; if nothing does, re-scope `org` whenever `members`/`leads` would be resent).

- [ ] **Step 1: Failing tests** in `tickShared.test.ts`: `changedSince` returns only entries with `rev > rev`, is the same array instance for a second call with the same batch and rev, and a different result for another rev. In `snapshot.test.ts`: `it("an old call-out acked now reaches its viewers")` (raise an instance, advance 100 ticks, ack it: the next tick's `ledger` for its Team Lead and the agent contains it with status `acked`); `it("an incident moving to Investigating is sent")` (status change only, same count: next tick has `incidents`).
- [ ] **Step 2:** Run → FAIL (the module does not exist yet).
- [ ] **Step 3:** Implement `tickShared.ts` and the `tickMsg` changes.
- [ ] **Step 4:** New tests and the equivalence test PASS; `npm test`, typecheck, lint green.
- [ ] **Step 5:** Commit `perf(stream): share the ledger, incident and team work across streams each tick`.

### Task 4: Agent fast path

**Files:** Modify `lib/server/tickShared.ts`, `lib/server/snapshot.ts`. Test: `lib/server/tickShared.test.ts`.

**Interfaces:**
- Produces in `tickShared.ts` (per batch): `agentByUid(S, b): Map<string, Agent>`, `incidentsByAgent(S, b): Map<string, Incident[]>`, and `ledgerByAgent(S, b, rev): Map<string, Instance[]>` (built from `changedSince`).
- `tickMsg` for `view.role === "agent"`: `agents` = `[agentByUid.get(who)]` (or `[]`), `ledger` from `ledgerByAgent` when `since` is set (a first snapshot may still use `scopeLedger`), `incidents` from `incidentsByAgent`. Results must equal what `scopeAgents`/`scopeLedger`/`scopeIncidents` give.

- [ ] **Step 1: Failing test** `it("indexes agree with the scope functions for every agent")`: on a `simFloor({agents: 120, seconds: 1800, seed: 3})`, for every agent view, the index-based agents/ledger/incidents equal `scopeAgents`/`scopeLedger(changedSince)`/`scopeIncidents`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Test and the equivalence test PASS; `npm test`, typecheck, lint green.
- [ ] **Step 5:** Commit `perf(stream): agents read their own row, call-outs and incidents by index`.

### Task 5: Spread reconnects; alerts synced once per page

**Files:** Modify `lib/server/streamLife.ts`, `lib/server/streamLife.test.ts`, `lib/client/store.ts` (alert sync), `lib/client/store.test.ts`.

**Interfaces:**
- `endStreamWhen(end, { lifetimeMs, watchFloor, floorDelay?: () => number })`; `FLOOR_SWITCH_SPREAD_MS = 15_000`; default `floorDelay = () => Math.floor(Math.random() * FLOOR_SWITCH_SPREAD_MS)`. The returned stop function also cancels a pending floor-switch end.
- Client: `syncAlerts()`/`pauseAlerts()` on `init` only for the first `init` after the page loads (a module-level flag); later reconnects skip it. The dev bar's switch still calls them directly.

- [ ] **Step 1: Failing tests** (fake timers): `it("ends after a random delay when the floor changes")` — with `floorDelay: () => 9000`, `end` is not called at 8,999 ms and is called once at 9,000 ms; `it("stop cancels a pending floor-switch end")`; store.test.ts `it("syncs alerts on the first snapshot only")` — two `init` messages call the mocked `syncAlerts` once.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; `npm test`, typecheck, lint green.
- [ ] **Step 5:** Commit `perf(stream): spread reconnects after a floor switch; sync alerts once per page`.

### Task 6: Measure and record

**Files:** Modify `tools/bench/stream-fanout.ts` (only if Task 1 moved the floor builder), `docs/BACKLOG.md` (item 35), `README.md` (stream section, if it describes `queues`).

- [ ] **Step 1:** Run `npm run bench:stream -- --agents 1000 --hours 8 --rounds 60` three times; take the median run. Expected: p95 under 100 ms and under 1024 KB/s. If either target is missed, stop and report the numbers and the per-role breakdown instead of tuning further.
- [ ] **Step 2:** Record before and after in backlog item 35 (keep the item open for the nginx `worker_connections` / HTTP/2 check, close the rest) and in the README if it documents `queues`.
- [ ] **Step 3:** `npm test`, typecheck, lint, `npm run build` green.
- [ ] **Step 4:** Commit `docs: stream cost before and after`.
