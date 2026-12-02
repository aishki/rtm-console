# Stream cost · Design (short)

Date: 2 December 2026. Backlog item 35. Stacked on PR #64 (`feat/cgsauth-sign-in`), branch `perf/stream-cost`.

## Why

With sign-in, every associate who opens the console holds one `/api/stream`. Each stream runs `tickMsg()` (`lib/server/snapshot.ts`) once per engine second. `npm run bench:stream` (`tools/bench/stream-fanout.ts`) measured 1,000 agents, 63 Team Leads, 16 Managers and 2 Admins, 8 hours into a shift: **p50 209 ms, p95 444 ms, max 590 ms** of Node's one thread per second, **7.8 MB/s** sent, and **537 ms** to rebuild every first snapshot after a floor switch. The cost grows through the shift.

## Goals

- Same benchmark, same floor: **p95 under 100 ms per second** and **under 1 MB/s**.
- **Nothing anyone sees changes.** A console built from the deltas must equal one built from a fresh snapshot, for every role.

## Non-goals and anti-goals

- No change to tick frequency (nudges stay immediate), the rules engine, or what each role is allowed to see.
- No new state shared between streams beyond what one tick computes (no cross-tick caches that can go stale).
- Do not trade correctness for speed: a missed call-out or incident update on a console is a failure even if the numbers improve.

## Approaches

| | Approach | Trade-off | Outcome |
| --- | --- | --- | --- |
| A | Targeted changes in `tickMsg()` with work shared per tick (cached per batch, like `wireCache`), plus sending `queues` only to roles that show them | Small, local; keeps the protocol nearly the same | **Chosen** (approved 2 Dec 2026) |
| B | Group streams by scope and build one message per scope | Little to share: almost every agent has a scope of their own | Rejected |
| C | Fewer ticks for agents (for example every 5 s) | Cheaper, but delays nudges and the agent's own timers | Rejected |

## Design

1. **`queues` only for roles with the Console tab** (`PERMS[role].tabs.includes("console")`: Admin, Manager, Team Lead). My View and Dashboards never read it. Leaders get the full set on the first snapshot and after a roster reload, then only the queues whose numbers changed, in a new field `queuesChanged`; the browser merges it into what it has (`lib/client/store.ts`).
2. **Work shared per tick.** Every stream is on the same ledger revision after each tick, so the ledger entries changed since that revision are found once per batch and each stream scopes only those. Incidents: one JSON fingerprint of the whole incident list per batch; a stream re-scopes its incidents only when the fingerprint differs from the one it last saw. Teams (`org`) are re-scoped only when the roster changes.
3. **Agent fast path.** For an agent view, its own row, call-outs and incidents come from per-batch indexes by uid instead of filtering the whole floor.
4. **Floor switch.** On a floor change each stream ends after a random 0–15 s delay instead of at once. The browser re-registers its desktop-alert subscription only on the first snapshot after the page loads, not on every reconnect.

## Constraints

- The client's merge rules (`apply()` in `lib/client/store.ts`) define what a console shows; the equivalence test uses the same merge code.
- Measured before and after with `npm run bench:stream -- --agents 1000 --hours 8 --rounds 60`; numbers go in backlog item 35 and the PR.

## Left to the builder

File layout of the per-batch caches, the exact test floors, and how the merge logic is extracted for testing.
