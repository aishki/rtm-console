# RTM Console · Backlog

Everything still open as of **2 December 2026** (sign-in, items 2 and 23, moved to Section 8 that day), with items 31 to 34 and the `next` version last reviewed on 1 December (the other items were last reviewed on 10 November, unless they give a later date). Done items are listed at the end (Section 8) so their numbers stay stable.

Related: [README](../README.md) (code layout, API reference, backend task list) · [Data architecture](data-architecture.md) (data model, database options, open decisions) · [Simulation Guide](RTM_Console_Simulation_Guide.pdf).

## Where things stand

- **Live on CGSPH** (rtm.teamcgs.io), on `main` at b672e32 since 9 November 2026: the five screens, the rules engine, the live Genesys floor and PostgreSQL storage. All 24 tables are in production and filling from the live floor (checked in pgAdmin on 9 November).
- **Saved and carried over a restart:** rules and rule overrides, people, queues and the WFM mapping, shifts, call-outs, strikes, incidents (with owner, notes and closing note), desktop-alert subscriptions and deliveries, the audit trail, and today's raw Genesys events.
- **Tests:** 498 (472 unit tests pass, 26 PostgreSQL integration tests skip without a database). Typecheck and lint pass.
- **Merged 10 Nov 2026 (PR #55), not yet redeployed:** multi-pick LOB and queue filters on the agent grid; agent name or ID search on Agents with incident reports, the investigation register and the Instance Ledger; multi-pick queue filters on the register and the ledger, whose filters now sit in the table panel. AHT and adherence show **N/A** instead of the old 420s and 96% defaults, and an Offline agent with no calls today shows N/A for every number (items 9 and 30).
- **Pull requests merged:** up to #62. Those after #54 are merged but not recorded here as deployed: check the server's commit before the next deploy.
- **Built, not merged or deployed (2 Dec 2026):** sign-in with CGSAuth, on branch `feat/cgsauth-sign-in` (items 2 and 23, Section 8). It adds two migrations, `app_session`, sign-in routes and a new sign-in screen, and drops `RTM_SITE_PASSWORD`. The migrations and the PostgreSQL integration suite have not run on a real database yet.
- **Not built:** the incident-report form (item 7), history screens (item 28), and the Genesys parts that need conversation and adherence data (items 9 and 10).

## 1. Before a wider rollout

| # | Item | Notes | Where in the code |
| --- | --- | --- | --- |
| 1 | **Gencloud feed adapter** | No longer a stub: the live adapter is merged (PR #7), with real state mapping and service level (PR #16) and paced startup requests (PR #17). Still missing the parts that need conversation and adherence data (items 9 and 10). The Genesys access decisions (sign-in type, topics, limits) are still open | `lib/feed/GencloudFeed.ts`, constructed in `createLive()` in `lib/server/runtime.ts` |

## 2. Product gaps

| # | Item | Notes |
| --- | --- | --- |
| 7 | **Incident-report form** | "Open incident draft" only shows a toast (`onDraft` in `app/(console)/console/page.tsx`) |
| 8 | **Replay speed** | Fixed at 60×, so a nine-hour shift takes nine minutes. Proposed: an instant mode as the default plus a speed selector. **Awaiting a yes or no** (`REPLAY_SPEED` in `lib/feed/CsvReplayFeed.ts`) |
| 9 | **Adherence** | Genesys has no adherence; it comes from NICE IEX, which is not connected. On live, adherence shows **N/A** on agent cards, My View and the Adherence tile ("No adherence feed"), and the Adherence breach rule cannot fire. The simulator invents values and a replay uses the file's; `deriveAdh` (drift by time in status) runs only for those. Until 10 Nov 2026 live showed a fixed 96% placeholder. Next: connect NICE IEX and pass its figure as `adh` on agent state events |
| 10 | **Calls waiting** | Not in Genesys interval exports, so the Queue backlog rule cannot fire on imported data |
| 11 | **One floor or several queues** | The console shows one set of queue numbers; the October export has 48 queues |
| 12 | **Status mapping table** | Genesys statuses are guessed by name (`guessState()` in `lib/csv/parse.ts`). Should be an agreed, editable list. The live feed's mapping is in `status_mapping` but not read: see item 26 |
| 13 | **Elevance Sans font** | Files were never supplied; the system font renders instead. Add the `@font-face` to `app/globals.css` when they arrive |
| 14 | **Smaller `bits-logo.png`** | The committed logo is 2.7 MB and could be replaced with a smaller export |
| 22 | **Rule overrides: Managers edit any Tower** | Phase 1 step 4 (9 Nov 2026). The decision is that a Manager edits only their own Towers, Sub-Towers and LOBs, but nothing links a Manager to a Tower yet, so any Manager can change any override. Needs that link (from the reporting lines or a list per Tower) before it can be enforced (`patchOverride()` in `app/api/rules/route.ts`) |
| 24 | **Rule overrides: not tried in a browser** | The Rules tab's override rows, the place picker and the "Several LOBs" CSV are covered by tests but were never clicked through: the local database has no queue map yet. Upload the mapping workbook on the Console, then add, change and remove an override on the Rules tab |
| 25 | **Floor call-outs for a group: who sees them** | A queue rule that fires for a Tower, Sub-Tower or LOB is a floor call-out, so every leader role sees it, not only that group's leaders. Scope it to the group once leaders are linked to Towers (item 22) (`inScope()` in `lib/engine/scope.ts`) |
| 26 | **Admin screen for alert routes and the state mapping** | `notification_route_step` (who each strike reaches) and `status_mapping` (Genesys status to console state) are in the database but the app uses its own copy in the code (`stageFor()` in `lib/engine/escalation.ts`, `lib/feed/gencloud/state.ts`), so editing a row changes nothing. A test fails if they disagree. Build a screen to edit them, and have the engine and the feed load them from the tables at start-up. `genesys_region` is likewise a copy of `lib/orgs.ts` |
| 27 | **Reassigning an incident's owner** | Whoever starts an investigation owns it (deployed 9 Nov 2026, PR #53; see Section 8). Missing: handing it to someone else. Add an "Assign to" choice with item 7, saved with an audit entry. `priority` and `root_cause` stay empty by design (severity and dispositions cover them) |
| 28 | **History, audit and alert-log screens** | Closed call-outs and incidents from earlier days, `audit_event` and `notification_log` are saved and kept forever, but no screen shows them: the console shows today and what is open |
| 31 | **Agent desktop app (`/api/desktop`)** | Merged in PR #61, with a limit on calls per agent and normalized remarks in PR #62 (both 1 Dec 2026); not yet deployed as far as this backlog knows. Built for the desktop developer's pop-up app: `GET /api/desktop/nudges?usdomain=AH35246` lists an agent's open nudges, `POST /api/desktop/nudges/{id}/ack` with `{ usdomain, remarks? }` acknowledges one through the engine (`ack_via = 'desktop'`), and a test key gets a separate test list (`POST /api/desktop/test/seed`). Key in `X-RTM-Key`. Each Domain ID may make 60 list calls and 30 acknowledgements a minute, then gets 429; control characters in `remarks` become spaces. Open: (a) deploy PRs #61 and #62 together, **before the live key is set**: set `RTM_DESKTOP_KEY` and `RTM_DESKTOP_TEST_KEY` on CGSPH and run the `desktop_ack_via` migration at the next deploy (tested up, down and up again on a scratch PostgreSQL 17.9 on 1 Dec 2026). **Run it before setting the live key:** without it, the first desktop acknowledgement is refused by the database, and the write queue keeps retrying it, so nothing after it is saved; (b) only the org on screen is answered, so an agent on another org's floor gets no nudges; (c) an agent whose Genesys name has no Domain ID never matches; (d) .US accounts: the app sends the plain `AH35246` form, and the developer may change that; (e) after a restart, open nudges are worded again from the agent's current state, so a time in the text can differ from the one first shown; (f) the app's sign-in: move from the shared key to a per-agent sign-in for the desktop app (separate from the browser sign-in, which is done); (g) the developer still has to say whether the app calls RTM from each PC or through their own server: needed before the live key is handed over; (h) up to about 1,000 agents may use it at once: the limit was tested with 1,000 simulated agents, the HTTP layer was not load-tested; (i) the limit counts in one process and starts again at a restart (item 16): check on the server that RTM runs as one process, and that nginx limits the size of a request body; (j) the developer's guide (v1.1) is kept outside the repository: send it with the test key, since it describes PR #62 |
| 30 | **Filters and N/A: follow-ups** | From `feat/ui-multiselect-search` (10 Nov 2026). (a) Done on `perf/server-ledger-pages` (18 Nov 2026): both exports now download what the search and filters show. (b) The ledger's stage filter is still single-pick. (c) The Offline N/A display was covered by tests but not seen on screen (the simulator had no Offline agents): check it on CGSPH after the deploy. (d) The LOB filter was tried in the browser with a made-up mapping only, since the simulator has none |

## 3. Engineering

| # | Item | Notes |
| --- | --- | --- |
| 15 | **Tests for API routes and screens** | The engine, import, feeds, store and PostgreSQL writes are tested; the API routes and screens are not |
| 16 | **Running more than one server** | The engine lives in one process, so the app cannot be load-balanced as is. Options are in the data architecture document, Section 9 |
| 17 | **Replay cleanup** | Abandoned replays stay in memory until the user exits or eight others push them out (`MAX_REPLAYS` in `lib/server/runtime.ts`). Add an idle timeout |
| 20 | **Data source switch: follow-ups** | Merged in PR #10 (7 Oct 2026). An Admin can switch the floor between the Gencloud feed and a simulation that uses real team and agent names (README, "Switching the data source"). Open: exports and the ledger of a simulation are not marked as simulated; team leads and managers in a simulation are still the sample ones, not the real supervisors the live floor now has |
| 32 | **Update `next`** | `next` is 16.3.8. Update it and `eslint-config-next` together to **16.4.6** (16.4.1, named here before, does not include every fix; 16.4.5 is the minimum). In its own PR, with the dev server, the production build and the five screens checked, then a redeploy. Run `npm audit` again afterwards: on 1 December it listed 11 advisories, 2 of them critical (`next`, and `cross-spawn`, which is development only). Never `npm audit fix --force` |
| 33 | **Input and export hardening** | From the review of 1 Dec 2026, outside the desktop API: make the checks on typed text the same everywhere, and review the CSV exports. Details are kept outside this repository until fixed |
| 34 | **Write queue: error handling** | Make the queue that saves records more tolerant of errors (`lib/store/postgres.ts`). Details are kept outside this repository until fixed |
| 35 | **Stream cost with every associate signed in** | Measured 2 Dec 2026 with `npm run bench:stream` (`tools/bench/stream-fanout.ts`): 1,000 agents, 63 Team Leads, 16 Managers, one open stream each. 8 hours into a shift, the per-second stream work takes p50 209 ms and p95 444 ms of Node's one thread, and sends 7.8 MB/s. About 7 KB of each 7.3 KB message is `queues`, the whole floor's queue numbers, sent every second to every stream, though My View does not show them (the simulator changes every queue every second, so live traffic is lower). The cost grows through the shift, because every stream filters the whole ledger and incidents each second. A floor switch rebuilds every first snapshot at once, about 0.5 s. Fixes, all in `tickMsg()` (`lib/server/snapshot.ts`), in their own PR with before-and-after numbers: no `queues` for agents and only changed queues for leaders; a direct lookup of an agent's own row; re-scope the ledger and incidents only when their revision changes; spread reconnects after a floor switch with a random delay. Also check nginx's `worker_connections` (each stream holds two connections) and HTTP/2 on CGSPH |
| 29 | **Updates missed while the app restarts (deploy gap)** | Found 10 Nov 2026. During a redeploy (`app-ctl stop` then `start`, about 10 seconds) nothing receives Genesys updates, and Genesys does not resend them. **Lost:** calls that end in the gap are not added to Calls, Xfr or Short and are not in `source_event_stream`, so no later restart rebuilds them (AHT is fine: it is Genesys's own figure); a breach already under way at reconnect is marked as raised (`seed` in `applyAgentState()`, `lib/engine/engine.ts`), so that occurrence gets no call-out. **Calls in progress at the restart** are learned only from their next update (`CallTracker` in `lib/feed/gencloud/conversations.ts`): if that update is the hang-up, the call is not counted; an agent still in ACW for a call that ended in the gap shows On Call (Genesys routing stays INTERACTING) until wrap-up ends, so Extended ACW cannot fire and Long call may. **The write queue is in memory and is not saved on stop** (no SIGTERM handler), so up to about a second of records can be lost. Fixes: (a) save the write queue on SIGTERM before exiting (`lib/store/postgres.ts`); (b) at start-up, read the active conversations on the watched queues so calls in progress and ACW are tracked from the start (`lib/feed/GencloudFeed.ts`); (c) optionally back-fill calls that ended in the gap from Genesys conversation details. Until then, deploy outside floor hours |
| 21 | **Design system: follow-ups** | Published on 8 Oct 2026 at https://claude.ai/artifact/Kpd3Lb6FXFS1tKrVqRVSR9 (private to its owner until shared), last synced from `main@b5f2469`. Rebuilt by the scripts in `tools/design-system` (see its README); publishing is a separate, manual step. Open: four colour pairs from the tokens miss contrast minimums and were kept as they are (field border `neutral-350` on white 1.5:1, subtle text `neutral-700` on white 3.8:1, `turquoise-text` on `pale-turquoise` 4.05:1, the `warning` card ring 1.7:1); previews use the system font until Elevance Sans arrives (item 13); editing a radius or spacing token on the page does not change the previews; `opssup-logo.png` was left out (item 18) |

## 4. Decisions waiting on someone

Settled and taken off this list: the database (PostgreSQL), the org structure (Genesys supervisors, with the CGS directory filling gaps, and the WFM mapping workbook), what a shift is (one US Eastern day), and raw events (kept for the current Eastern day only).

| Decision | Owner | Blocks |
| --- | --- | --- |
| Genesys access: OAuth grant, topics, current limits | Genesys administrator | Item 1 |
| Adherence source | WFM | Item 9 |
| Agreed status mapping | WFM | Item 12 |
| One floor or one set of numbers per LOB | WFM, Operations | Item 11 |
| Which Towers, Sub-Towers and LOBs each Manager owns | WFM, Operations | Items 22 and 25 |

## 5. Small open points

- **Simulation guide cover** credits "Arielle Jimera, UI/UX Designer / Developer · BITS Automation Team", and the FAQ says to contact the BITS Automation Team. Wording not yet confirmed.
- **Guide screens are drawn mock-ups**, not screenshots. Real screenshots are an option.
- **Genesys details in the data architecture document** (topic names, about 1,000 subscriptions per channel, about 24-hour channel lifetime) come from public documentation and are not yet confirmed against the tenant.
- **Data architecture diagrams** are Mermaid and have not been checked as rendered on GitHub.
- **Nudge pop-up** was verified by its rendered content, never by screenshot.
- **Import dialog**: starting a replay and the error list were exercised through the API and tests, not clicked through in the browser.

## 6. Suggested next steps

- **On production:** see an incident's owner and notes survive a restart, once a third strike opens one.
- **Deploy PRs #61 and #62** outside floor hours, with the migration before the live key (item 31).
- **Items 33 and 34:** hardening. Next after the deploy.
- **Item 32:** update `next` to 16.4.6, with `eslint-config-next`. Never `npm audit fix --force`.
- **Item 24:** click through rule overrides in a browser, now that the queue map exists.
- **Item 7:** the incident-report form, with reassigning an incident's owner (item 27).
- **Sign-in (branch `feat/cgsauth-sign-in`), before it merges:** regenerate `lib/db/schema.ts`, run both migrations up, down and up and the PostgreSQL integration suite on a real database, and sign in once in a browser with a real account.
- **Deploying sign-in:** run both migrations (`1794190000000_sign_in`, `1794190000001_push_signed_in`; the second deletes saved desktop-alert subscriptions, so each browser registers again). Set `MONGODB_URI_CGSAUTH` (the production CGSAuth, `mongodb+srv` or `tls=true`), `RTM_ADMIN_IDS` and `RTM_SENIOR_IDS`, and optionally `NEXT_PUBLIC_SUPPORT_URL`. Remove `RTM_SITE_PASSWORD`. Open egress from CGSPH to Atlas. Leave `NEXT_PUBLIC_VIEW_AS` off. Serve staging and production over HTTPS only (nginx in front): outside development and test the session cookie is always `Secure`, so over plain HTTP the browser drops it and nobody stays signed in.
- **After sign-in:** CSRF protection beyond SameSite=Lax, and a screen for the Admin and Senior lists.

## 7. Things to remember

- **The repository is public.** Never commit `GenCloudOverall/` (real exports with internal queue names and IDs), `design_handoff_rtm_console/`, or `docs/vrs-admin-manual.pdf`. All three are in `.gitignore`. The logos in `public/assets/logos/` are committed.
- **Three places this build deliberately differs from the design prototype:** Adherence breach and Transfer rate fire once per shift (the prototype re-fired them on every state change); Senior Leader has no Rules tab (follows `PERMS`); a replay is private to the session that started it.
- **Compact buttons are 32px** per the design README, although the prototype renders them at about 38px.
- **Commits** use Conventional Commits, authored as the repository owner with no co-author trailer. Work goes on a branch and through a pull request.
- **To rebuild the guides:** `python docs/build_pdf.py` for the simulation guide, `python docs/build_pdf.py backend` for the backend guide (run from Bash; needs Chrome or Edge, and `pip install pypdf`). Edit `docs/src/*.html`, not the PDFs.
- **Every gap or planned integration** goes in this backlog and in the backend guide's Known gaps.
- **To re-sync the design system:** `node tools/design-system/build.mjs` then `node tools/design-system/gen.mjs`; the output lands in the ignored `.design-system/` folder and is published to the artifact from there. The sample data in `tools/design-system/demo.ts` is invented and must stay that way.
- **Local dev:** `npm run dev`, with `.env.local` copied from `.env.example` (`NEXT_PUBLIC_FEED=sim`, `NEXT_PUBLIC_VIEW_AS=1`).

## 8. Done

| # | Item | How it was closed |
| --- | --- | --- |
| 2 | **Sign-in and roles (RBA)** | Built 2 December 2026 on `feat/cgsauth-sign-in` (not merged or deployed). People sign in with their CGSAuth Domain ID and password, a 12-hour session is kept in `app_session`, and CGSAuth is asked again at most every 5 minutes. The role comes from the floor: Domain IDs in `RTM_ADMIN_IDS` and `RTM_SENIOR_IDS` are Admin and Senior Leader, then the Genesys reporting lines give Team Lead, Manager or Agent. "View as" is for signed-in Admins only, with `NEXT_PUBLIC_VIEW_AS=1`. Sign-in is rate limited (10 a minute per IP address and ID, 20 per ID) and uses cgsone's lockout (10 wrong passwords, 15 minutes). Replaces the shared password wall (`RTM_SITE_PASSWORD`). **Left over:** (a) CSRF protection beyond SameSite=Lax; (b) a screen for the Admin and Senior lists; (c) CGSPH egress to Atlas, and the production CGSAuth address; (d) regenerate `lib/db/schema.ts` and run both migrations up, down and up, plus the PostgreSQL integration suite, on a real database (none ran in development); (e) an end-to-end browser sign-in with a real account. Known trade-off: if a Genesys account is misnamed so that its Domain ID matches another person's, the higher role wins |
| 3 | **Database** | PostgreSQL, decided October 2026. Phases 0 to 3 (24 tables) merged in PRs #39 to #52 and deployed to CGSPH on 9 November 2026 |
| 4 | **Real IDs instead of names** | Agents, call-outs and incidents are keyed by Genesys user ID (PR #46) |
| 5 | **Shift start and end** | One shift is one US Eastern day. At Eastern midnight the live floor starts a new `shift` row, strikes start again at zero and raw events are cleared (PRs #36 and #51). The simulator and replays do not roll over |
| 6 | **Org structure source** | Supervisors come from Genesys, with the CGS directory filling gaps (PR #48); Towers, Sub-Towers and LOBs come from the WFM mapping workbook (PR #49). About 35% of agents still have no supervisor in Genesys and reach admins only |
| 14 | **Logos in the repo** | Committed in PR #5. The smaller `bits-logo.png` stays open above |
| 18 | **Unused `opssup-logo.png`** | Removed from `public/assets/logos` |
| 19 | **Desktop alerts: production readiness** | Marked complete by the owner on 23 November 2026. Merged in PR #10; nudges go only to the agent they are about (PR #18); subscriptions are saved in `push_subscription`. The Got it, Send reason and Acknowledge buttons were checked on the simulator (9 November 2026). Not done when it was closed: the closed-browser test in Chrome and Edge, and IT's part (allowing the Google and Microsoft push services through the firewall, pre-granting notification permission, keeping Chrome running in the background). Subscriptions followed the "View as" person until sign-in; on `feat/cgsauth-sign-in` (item 2) they belong to the signed-in Domain ID, and the `TODO(SSO)` note is closed |
| 23 | **Admins and Senior Leaders audited by role only** | Closed with sign-in (2 December 2026, same branch). Every audited change now keeps the signed-in person's Domain ID in `audit_event.actor_domain_id`, so an Admin or Senior Leader is named, not only their role. `actor_id` still holds the floor uid (null for them) |
| 27 | **Incident owner, closing note and comments** | Owner, notes and closing note deployed 9 November 2026 (PR #53). Reassigning stays open above |
