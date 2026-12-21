# RTM Console

Real-time monitoring and escalation for the live floor. Agent states flow from the Gencloud/NiceIEX feed through a configurable rules engine, and breaches climb a ladder: **Nudge (agent) → Leader (TL) → Ops (Ops + Manager, with an incident number)**. Five role views (Admin/WFM, Senior Leader, Manager, Team Lead/AM, Agent) scope every number to the viewer's span.

Next.js 16 (App Router) + React 19 + TypeScript + Tailwind v4, styled with the BITS Design System tokens.

This README is the developer handoff. It covers what is built, what is stubbed, and where each remaining piece of work plugs in.

## Status

| Area | State |
| --- | --- |
| Rules engine, escalation, scoping, permissions | Done, unit tested |
| Five screens, layout chrome, CSV replay dialog | Done, checked against the design reference |
| API routes with server-side permission checks | Done |
| Floor data import (Excel template or CSV, 60× replay) | Done |
| Floor simulator | Done, dev and production |
| **Gencloud/NiceIEX feed adapter** | **Implemented (v1).** Live: agent presence/routing and queue metrics. See [Backend work 1](#1-gencloud-feed-adapter) for env and run instructions. |
| **Sign-in (role and span from the session)** | **Built on `feat/cgsauth-sign-in`, not yet merged or deployed.** People sign in with their CGSAuth Domain ID and password. See [Sign-in](#sign-in) and [Backend work 2](#2-sign-in) |
| **Persistence** | **Phase 0 done:** rules survive a restart in PostgreSQL (`PERSISTENCE_MODE=postgres`). The shift, ledger and incidents are still in memory. See [Backend work 3](#3-persistence) |
| Incident-report form ("Open incident draft") | Stub, shows a toast only |
| Elevance Sans font | Files not supplied; system UI font renders instead |

## Run it

```bash
npm install
cp .env.example .env.local
npm run dev        # http://localhost:3000
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run build` / `npm start` | Production build and server |
| `npm test` | Engine unit tests (Vitest) |
| `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit` |
| `npm run db:up` | Starts the local PostgreSQL container (Docker, port 5435) |
| `npm run db:migrate` | Brings the database up to date. Run before every deploy |
| `npm run db:make -- name` | Creates a new migration file in `lib/db/migrations/` |
| `npm run db:status` | Lists migrations and which have run |
| `npm run db:rollback` | Undoes the last migration. Local only: refused for staging and production |
| `npm run db:types` | Regenerates `lib/db/schema.ts` from a migrated database |
| `npm run db:role-passwords` | Prints new passwords for the RTM database roles and the `ALTER ROLE` lines that set them from a hash (one-time pgAdmin setup). Run it in a terminal of your own |

### Environment

`lib/env.ts` checks every setting when the server starts and stops with one message listing every problem. `.env.example` is the full list; copied as it is, it fails the check on purpose until `APP_ENV` and `PERSISTENCE_MODE` are filled in.

| Variable | Meaning |
| --- | --- |
| `APP_ENV` | Required: `development`, `test`, `staging` or `production`. Not `NODE_ENV`. |
| `PERSISTENCE_MODE` | Required: `postgres`, or `memory` (development and test only; nothing survives a restart). |
| `DATABASE_URL` or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | The database, for `postgres` mode and the `db:*` scripts. `DATABASE_URL` wins. The local container's values are in `.env.example`. |
| `DB_SSLMODE`, `DB_CA_CERT` | TLS to the database. `verify-full` by default; `disable` for the local container. `DB_CA_CERT` adds a certificate authority, such as the RDS bundle. |
| `DB_MIGRATE_USER`, `DB_MIGRATE_PASSWORD` | The login `npm run db:migrate` uses instead of `DB_USER` (`rtm_migrator` in production, while `DB_USER` is `rtm_app`). Both or neither. The app never uses it. |
| `NEXT_PUBLIC_FEED` | **No longer used.** The setting is still accepted, but nothing reads it: every org with a token starts at boot, and each person chooses their own floor (see "Choosing a floor"). Remove it from `.env.local`. |
| `GENESYS_TOKEN` | Hand-grabbed supervisor bearer token for **Anthem Commercial** from the browser DevTools Network tab (Authorization header of an api.mypurecloud.com request). Short-lived. Seeds Commercial's first start only: a token pasted on `/admin/token` replaces it (see "Refreshing the Genesys token"). `GBD_TOKEN`, `SPECIALTY_TOKEN`, `INGENIO_TOKEN` and `CAREMORE_TOKEN` do the same for Anthem GBD, Anthem Specialty, Anthem Ingenio and Caremore. |
| `RTM_ADMIN_SECRET` | Secret for `/admin/token`, at least 16 characters. While unset, the page refuses every request. |
| `MONGODB_URI_CGSAUTH` | The CGSAuth MongoDB connection string, where Domain IDs and passwords are checked (see "Sign-in"). The address must name its database (`.../cgsauth`), and be `mongodb+srv://` or carry `tls=true`; a plain `mongodb://` without TLS is refused outside development and test. **While unset, sign-in answers "unavailable" and nobody can get in.** Quote it in `.env.local`. Never commit the real one. |
| `MONGODB_URI_CGSONE` | The CGS One MongoDB connection string, where the Admin and Senior Leader groups and the log of changes to them live (see "Access"). Same rules as `MONGODB_URI_CGSAUTH`: the address must name its database, and be `mongodb+srv://` or carry `tls=true` outside development and test. The account needs write access to the `customgroups` and `rolegrantlogs` collections. **While unset, access is managed in server settings:** the Access screen is read-only and only `RTM_ADMIN_IDS` count as Admins. Quote it in `.env.local`. Never commit the real one. |
| `RTM_ACCESS_LOCKED` | Optional, `"true"` or `"false"` (default: unset, which is `"false"`). `"true"` limits adding and removing people on the Access screen to the developers named in `RTM_ACCESS_MANAGERS`; other developers still see the lists and history, with **Add person** and **Remove** disabled, and the API refuses their changes (403 "Adding and removing people is limited to designated access managers."). Locked with nobody named: nobody may change access from the screen. |
| `RTM_ACCESS_MANAGERS` | Comma-separated Domain IDs who may still add and remove people while `RTM_ACCESS_LOCKED` is `"true"`. They must also be developers (the Access screen is for `rtmdevs` only). Entries that are not two letters and five digits are ignored. |
| `RTM_ADMIN_IDS` | Optional emergency fallback, normally one or two Domain IDs (e.g. `AG12345,AG54321`). They always sign in as Admin, show on the Access screen as "From server settings" and cannot be removed there. Entries that are not two letters and five digits are ignored. Everyone else's Admin and Senior Leader role comes from the Access screen, and Team Lead, Manager or Agent from the Genesys reporting lines. `RTM_SENIOR_IDS` is no longer read: when this deploys its people lose Senior Leader until an Admin adds them on the Access screen, so have the list ready, add them straight after the deploy, then delete the variable. Fallback IDs must be live CGSAuth accounts (a stale one still counts as "another Admin" for the last-Admin guard). |
| `NEXT_PUBLIC_SUPPORT_URL` | Optional. Where the sign-in screen's help link goes: an `https://` page or a `mailto:` link. |
| `GENCLOUD_API_BASE` | Overrides Anthem Commercial's API address (default `https://api.mypurecloud.com`). The other orgs' addresses are in `lib/orgs.ts`. |
| `RTM_VIEW_CONFIG_ID` | Saved "CSBDProviderData" view ID (default: `9c9f8fd2-acab-4282-9442-ddba152f9c18`, the 90-queue voice-floor view). Only used while no queue map is uploaded: the live feed watches the queue map's queues (see "Queue mapping"). A saved view belongs to the Genesys user who saved it, so other users' tokens get a 404 for it. |
| `RTM_TIME_ZONE` | The floor's time zone, an IANA name (default: `America/New_York`). Sets the shift clock, the start of "today" for the queue numbers, and snapshot file names, whatever the server's own zone. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Desktop alerts over Web Push: the key pair (`npx web-push generate-vapid-keys`) and a `mailto:` or `https:` contact. All three or none. Without them, alerts only show while a console tab is open. |
| `CGS_AUTH_API_KEY`, `CGS_AUTH_BASE_URL` | Optional. The CGS associate directory's key and address (default `https://teamcgs.io`). With a key, agents and Team Leads who have no supervisor in Genesys get the directory's manager instead, looked up by Domain ID about once a second after the roster loads. Answers are kept for 7 days in `.rtm/cgs-managers.json`. RTM keeps only the manager's Domain ID from each record. |

`.env*` files are gitignored except `.env.example`.

### Logos

The brand logo PNGs are in `public/assets/logos/`: `carelon-global-solutions.png` (navbar), `bits-logo.png` (footer) and `carelon-icon-mark.png` (nudge). The originals are in the design handoff (`design/assets/logos`).

### What you see in each mode

- **Dev or prod with a Genesys token** (`GENESYS_TOKEN`, `GBD_TOKEN`, `SPECIALTY_TOKEN`, `INGENIO_TOKEN`, `CAREMORE_TOKEN`, or one pasted on `/admin/token`): every org that has a token starts at boot (all at once) and shows live agents and queues from the queue map's queues (Commercial falls back to the saved view while no queue map is uploaded). Bootstrap failure or an expired token keeps that org's feed silent until a fresh token is pasted on `/admin/token` or the server restarts.
- **Local development without Genesys tokens:** no org floor runs, so nobody gets in on a role from the roster. Only a listed Admin (a Domain ID in `RTM_ADMIN_IDS`, or in the Admin group once CGS One is connected) can sign in, and a developer (a member of `rtmdevs`, which needs `MONGODB_URI_CGSONE`) then chooses the **Simulator** (or the Demo floor) from the floor switcher: 199 simulated agents in 10 teams, starting at 08:15 with 15 minutes of history, random repeat offenders, and one 44-second feed outage four minutes in. Everyone else is told they were not found at sign-in (404), or that they have no access if their session was already open.

### The dev bar

In `next dev` a dark strip with a striped edge sits above the navbar. It holds the developer controls, so the context bar under the navbar keeps only what production needs (role, desktop-alert opt-in, feed status, shift clock). "View as" is not here: it sits in the context bar, in place of the role, for developers only (see "Sign-in"), in every build.

- **Data:** the floor choice (below): an org, the Simulator or the Demo floor. It changes only your own view.
- **Notifications:** switches that mute floor toasts, the nudge pop-up and desktop alerts in this browser. Toasts from your own clicks still show. The choice is saved in the browser.

Production builds never show the bar, and every notification stays on there. It is marked `TODO(prod)` in `components/chrome/DevBar.tsx` and `lib/client/devSettings.ts` for removal before go-live.

### Choosing a floor

Nobody's console changes because someone else chose a floor. Each session has its own floor, kept with the session (`app_session.floor`); a person's role, numbers and desktop alerts follow it, not a server-wide setting.

- **The switcher** sits in the context bar, just before the feed pill (and in the dev bar's **Data** radio). It lists the orgs the person is on, with their role on each ("Anthem GBD · US West", Team Lead). It is hidden for someone on one org who is not listed. A person on two orgs with different roles has each floor's own role and scope on that floor, not the highest one everywhere.
- **Default.** The org where the person's role is highest (Manager, then Team Lead, then Agent; a tie goes to the order Commercial, GBD, Specialty, Ingenio, Caremore). Listed Admins and Senior Leaders may view every org: their default is their last choice, else Commercial. A stored choice that no longer allows the person (they left that floor) is ignored, not deleted, and returns if they reappear. A replay still wins over the chosen floor until it is exited.
- **Simulator and Demo floor** are only for a real Admin (the real role, never "View as"). Each is private to the session that started it, saves nothing, keeps its own call-out and incident numbering and never sends desktop alerts. At most 4 private floors run at once, the oldest is stopped first; sign-out, a session's end and choosing an org free them. A private floor that has gone (evicted, or a restart) drops the session back to its default org.
- **The simulation uses real names.** Its floor keeps the simulator's shape (ten teams of 15 to 25 agents) but takes the ten largest teams of the roster of the org the session was viewing (else its default org) and the first agents of each. Team leads, managers and LOBs are not in the Gencloud roster, so the sample ones stay. Everything that happens on that floor (states, call-outs, incidents) is invented. The roster comes from that org's running floor, or from its saved copy (in the database, or `.rtm/roster.json` without one) when the token has expired; without either the sample teams and names are used and the pill reads "Simulation · sample floor". `.rtm/` is gitignored: it holds real people's names.
- **Not connected.** An org without a token is never started and costs nothing. Admins and Senior Leaders still see it in the switcher, marked "Not connected", and may choose it (they get the starting page, which is how a missing token shows); the starting and no-access pages carry the switcher too, so they can leave it. Other people only see orgs they were identified on.
- **Choosing** is `POST /api/floor`; `GET /api/floor` lists what the caller may choose. The caller's stream reconnects onto the new floor; other sessions are untouched. Each choice is audited as `floor.choose`.

### Sign-in

People sign in on `/` with their Domain ID and their CGS One App password, checked against CGSAuth (the MongoDB database the CGS One App also uses; set `MONGODB_URI_CGSAUTH`). Every page and API route needs a session: a browser without one is sent to `/` from any page (and returned to that page afterwards), and API calls answer 401. The agent desktop app's `/api/desktop/*` routes are the exception: they have no browser and check their own key.

- **Two steps.** Step 1 takes the Domain ID (two letters and five digits, e.g. AG12345; lower case, spaces and a pasted newline are fine) and `POST /api/login/check` says whether the ID would get in. The initials shown on step 2 are the ID's two letters. Step 2 takes the password and `POST /api/login` signs in.
- **Session.** A signed-in browser holds the cookie `rtm_session`: 32 random bytes, httpOnly, SameSite=Lax, valid for 12 hours from sign-in (fixed, not extended). It is Secure everywhere except development and test, where it is Secure only over HTTPS. The server keeps only its SHA-256, in the `app_session` table. CGSAuth is asked about a session at most every 5 minutes: it ends when the person is no longer active and enabled, their credential is gone, or their password changed after sign-in. If CGSAuth cannot be reached, people already signed in stay in. Every 5 minutes the server also deletes expired sessions and sweeps desktop-alert subscriptions left without a session.
- **Lockout.** Ten wrong passwords in a row lock the account for 15 minutes, the same rule as the CGS One App. The wrong-password message says so ("After 10 failed attempts your account locks for 15 minutes."). A temporary password must be changed in the CGS One App first.
- **Rate limits** (in memory, per server): sign-in allows 10 a minute for one IP address and Domain ID together and 20 a minute for one Domain ID from anywhere; the Domain ID check allows 30 a minute for one IP address and Domain ID together and 300 a minute in total. Over the limit the answer is 429. The address is the right-most `X-Forwarded-For` entry, the one our own reverse proxy added.
- **Who gets in (the pilot), and roles.** CGSAuth confirms who someone is, not what they may do. Only members of the five access groups in CGS One (see "Access") may sign in: `rtmadmins` (Admin), `rtmseniors` (Senior Leader), `rtmmanagers` (Manager), `rtmteamleads` (Team Lead) and `rtmagents` (Agent), plus the `RTM_ADMIN_IDS` fallback Admins. Anyone else, including people on a Genesys floor, gets the "We could not find that Domain ID" answer before CGSAuth is asked, and a signed-in person taken out of every group loses access on their next request. The group sets the role (the highest group wins if someone is in several), whatever Genesys says (`groupRole()`, `identify()` and `identifyAcross()` in `lib/engine/identity.ts`). Admins and Senior Leaders hold their role on every org without a floor. Managers, Team Leads and Agents must also be found on a connected org's floor by the Domain ID at the end of their Genesys name: that gives them the uid their span (team, reports) is worked out from, on each org they are found on. A Team Lead in Genesys added to `rtmagents` signs in as an Agent; an agent in Genesys added to `rtmteamleads` signs in as a Team Lead with no reports. Before the groups are first read (a restart with CGS One down), only the fallback Admins can sign in.
- **Audit.** Every sign-in attempt is written to CGSAuth's `loginauditlogs` (`success`, `bad_password`, `password_locked`, `rate_limited`; `app: "rtm"`), best effort: a failed write is logged and never blocks sign-in. The console writes only `loginthrottles` and `loginauditlogs` in CGSAuth, and never stores or logs a password. Changes the console audits in PostgreSQL keep the person's Domain ID in `audit_event.actor_domain_id`.
- **Sign-out** (`POST /api/logout`, always 200) deletes the session, clears the cookie and the "View as" cookie, and deletes that session's desktop-alert subscriptions, so the next person on a shared PC inherits neither.
- **View as** is for developers only: members of the `rtmdevs` group in CGS One's `customgroups` collection, managed in CGS One (RTM never writes it). A developer can view the console as any role and person (`rtm_view` cookie), whatever their own role, and acts with that role's permissions; the Developer tab, where Access lives, is also for developers only (below). Membership is read with the access groups (every minute), not the role viewed as, so a developer viewing as a Team Lead can switch back. Without `MONGODB_URI_CGSONE` nobody can use it.
- **Key 1 (developers):** shows a sample of the pop-up the role being viewed gets, worded as the engine words the real one and titled "Sample ·": Agent, their nudge (Overbreak); Team Lead, the strike-2 call-out to them; Manager, the operations escalation that notifies them; Admin, a critical Queue backlog call-out; Senior Leader, a critical Service level call-out. It is built in the browser: nothing is logged, counted or sent, so it is safe on a live floor, and a sample nudge's buttons only close it. Not while typing. On the demo floor, 2 and 3 still move the cue agent up the ladder and 0 picks another (for an Admin who is not a developer, 1 does too).
- **Demo buttons (tablets):** on the demo floor the dev bar also shows the presenter's keys as buttons, for a tablet with no keyboard: **Sample pop-up** (key 1, developers), **Next strike** (keys 2 or 3, or 1 for an Admin who is not a developer) and **New cue agent** (key 0). Each does exactly what its key does. Like the rest of the dev bar, they show only in `next dev` or a build made with `NEXT_PUBLIC_DEV_TOOLS=1`.
- Static files the sign-in screen needs (`/_next/static`, `/assets`, `/sw.js`) stay reachable. Everything else goes through `proxy.ts`, which only checks the cookie's shape; each route then checks the session in the database.

### Access

The pilot's five access groups (Admins, Senior Leaders, Managers, Team Leads and Agents) are managed on the **Access** screen, in the Developer area (`/developer/access`; the old `/access` address redirects there): only their members may sign in, and the group sets the role (see "Who gets in"). The screen is visible to developers only (members of `rtmdevs`, see "View as"), whatever their role and whatever role they view as; Admins outside `rtmdevs` do not get it. The API checks the same membership (403 "The Access screen is for developers only."). Without `MONGODB_URI_CGSONE` the group cannot be read, so nobody gets the screen.

- **Where they live.** In CGS One's MongoDB (`MONGODB_URI_CGSONE`): the groups `rtmadmins` (Admin), `rtmseniors` (Senior Leader), `rtmmanagers` (Manager), `rtmteamleads` (Team Lead) and `rtmagents` (Agent) in the `customgroups` collection (also `rtmdevs`, read only, for "View as" and the Developer tab), `{ name, members, createdAt, updatedAt }`. Members are read trimmed and upper-cased, so a member added from CGS One's own screens in lower case still counts.
- **Log first.** Every change writes a row to CGS One's role-grant log (`rolegrantlogs`: `app: "RTM"`, grant or revoke, the role, the person, who approved it, when) before the group is touched. If the row cannot be written, the change is refused ("We could not record this access change, so it was not applied. Please try again."). A grant also checks that the person is an active CGSAuth associate ("Associate not found" otherwise). The console writes nothing else in CGS One.
- **When it applies.** On the person's next request: roles are worked out on every request. The server keeps one copy of the groups in memory, refreshed from CGS One every minute and straight after each change. At start-up it waits up to 5 seconds for the first read before the org floors start.
- **Importing many people.** **Import CSV** takes a `.csv` file with exactly two headers, `domain id` and `role` (Agent, Team Lead, Manager, Senior Leader or Admin), at most 2,000 people and 256 KB. A preview looks every Domain ID up on the roster (CGSAuth's associates) and shows the matching name and what will happen to each row before anything is saved. A row is rejected when its Domain ID or role is invalid, or when the ID matches nobody, a terminated associate or a disabled account; the rest can still be imported. An associate on leave can be imported, with a warning. Anyone who already holds a role is skipped: an import never changes or removes a role. The import checks every row again, and each person gets their own log row, as with **Add person**.
- **Locking changes.** With `RTM_ACCESS_LOCKED=true`, only the Admins named in `RTM_ACCESS_MANAGERS` may add or remove people; every other Admin sees the lists and history with **Add person** and **Remove** disabled and a note saying why, and the API refuses their changes. Unset or `"false"`: every Admin may.
- **If CGS One goes down.** Everyone keeps their access: a failed refresh keeps the last good copy (and logs it). Changes answer 503 until it is back, and the screen shows the lists it last read, with the history marked unavailable. Only if nothing was ever read does the screen itself answer 503. A server restart during an outage is different: the copy is lost, so only the `RTM_ADMIN_IDS` Admins (and no Senior Leaders) have access until CGS One can be read again. Keep at least one live fallback ID.
- **Guards.** The last Admin cannot be removed ("There must always be at least one Admin."), checked against a fresh read, not the copy; a fallback Admin from `RTM_ADMIN_IDS` counts as another Admin. An Admin may remove themselves while another remains. A fallback Admin cannot be removed on the screen. A person in several groups takes the highest role. Changes are made one at a time: they queue, so two Admins removing each other cannot leave nobody.
- **Settings mode.** While `MONGODB_URI_CGSONE` is unset the screen shows the fallback Admins read-only (`managedIn: "settings"`), and changes answer 503 "Access is managed in server settings until CGS One is connected."
- **History.** The last 100 changes, newest first, with names from CGSAuth (a person with no active account shows by Domain ID). During an outage the history is unavailable but the lists are not.
- **Not built:** CSRF protection beyond SameSite=Lax.

### Genesys orgs

The console watches five Genesys organizations, listed in `lib/orgs.ts`: **Anthem Commercial** (Genesys US East, `api.mypurecloud.com`), and **Anthem GBD**, **Anthem Specialty**, **Anthem Ingenio** and **Caremore** (Genesys US West, `api.usw2.pure.cloud`). Each has its own token, users and queues.

- **Every org with a token runs all the time**, whoever is looking, so its call-outs, strikes and alerts keep going. They all start at boot at once, each on the roster saved last time, so people can sign in on any floor within seconds of a restart while its live roster loads in the background. An org without a token is not started ("Not connected"). Saving a token on `/admin/token` starts that org at once, with no restart.
- Desktop alerts (Web Push) come from every running org, to people identified on that org, scoped by their role there. The agent desktop app (`/api/desktop`) answers every org: nudges are collected from all of them, and an acknowledgement finds the call-out by number across orgs.
- An org watches the queue map's rows whose Org column names it (ignoring case and punctuation); a row with no Org counts for every org, so the orgs that do not have that queue list it as "Not in this org". The upload result and the Developer area's **Feeds & tokens** name the queues with no Org. An upload reconnects only the orgs whose queues it changes, including when only the Org is corrected. Commercial falls back to the saved view (`RTM_VIEW_CONFIG_ID`) while it has no rows; the other orgs watch nothing until they do.
- Which org someone views is a per-session choice. With PostgreSQL it is kept across restarts (`app_session.floor`); only a private simulator or demo choice falls back to the default org, because those floors are gone (the old `genesys_org.on_screen` column is unused). Each org's roster is saved separately (in `person`, `queue` and `queue_member`, or `.rtm/roster.json` for Commercial and `.rtm/roster.<org>.json` for the others), so a restart starts from that org's last roster.
- Admins and Senior Leaders receive desktop alerts from every org: their listed role applies on each floor.
- An org that has a token but never finishes loading keeps unlisted people who are on no other org at "The console is starting"; re-save its token on `/admin/token` to recover.
- The private floor cap (4) evicts the oldest private floor across all Admins, not just the caller's.
- Five feeds at once mean five Genesys request budgets and five engines' CPU and memory. The Genesys limits for five feeds are still to be confirmed (backlog item 1). US West has no saved view, so its orgs need their own tokens and a queue map: a token for an org with no mapped queues is refused, so upload the map first.

### Refreshing the Genesys token

The hand-grabbed token expires after about 8 hours. To replace it without restarting the server, use **Refresh token** on the org's card in the Developer area's Feeds & tokens section (`/developer/feeds`), or open `/admin/token`; both need `RTM_ADMIN_SECRET`. The feed pill no longer links to it. The pill only reports "not responding" once the feed has been silent for longer than the "Gencloud not responding" rule's threshold (30 seconds by default); shorter gaps are normal between the 5-second polls.

- Pick the org (it starts as the org you are viewing, else Commercial), then paste the admin secret (`RTM_ADMIN_SECRET`) and the new bearer token. A leading `Bearer ` is stripped.
- The server checks the token in that org's region: Genesys must accept it, and it must find the org's watched queues and read their statistics. The reply names the user and the Genesys org the token belongs to, so a token pasted under the wrong org shows.
- An accepted token is saved per org (`.rtm/genesys-token` for Commercial, `.rtm/genesys-token.<org>` for the others; gitignored), outlives a restart, and wins over the org's env variable (`GENESYS_TOKEN`, `GBD_TOKEN`, `SPECIALTY_TOKEN`, `INGENIO_TOKEN`, `CAREMORE_TOKEN`) from then on.
- That org's Gencloud feed reconnects with it, or starts if it was not running. The floor, ledger, incidents and strikes are kept: a roster resent mid-shift carries each known agent's strikes and shift counters over.
- The secret gates the save. The proxy still needs a session-shaped cookie to let the request through, but the route reads the session only to default the org, so an Admin whose session has lapsed, or whose org is not connected, can still save.

### Developer area

The **Developer** tab (`/developer`) is for members of `rtmdevs` only, whatever role they hold or view as (backlog item 39). It is dark from edge to edge, the header and footer included, and seven sections sit in a strip under the header. Its header drops the floor's View as / floor switcher / feed pill row; the feed pill shows at the top right of the Overview instead. Going in or out from a navbar tab, or with the browser's back and forward buttons, a circle grows from the RTM logo and repaints the page in the other theme (View Transitions; a plain switch in browsers without them or with reduced motion).

- **Overview:** what needs a developer now (a silent feed, dropped or failing database writes, an unreadable database, more than 20,000 open call-outs), tiles for the database, open call-outs (all orgs together, every open one whatever day it fired, split by org; the Console and Ledger count only the floor being viewed), the write queue, open streams and each org's feed (its agent count), each with a tooltip explaining the number, quick links, and a server log of what changed while the page was open.
- **Data out (cost):** the stream counts the bytes it sends browsers per Eastern day (last 7 days, in memory). The Overview's "Data out today" tile and the Health card price it at $0.09 per GB, AWS's rate for data leaving the server, and warn past $10 a day. An estimate of this app's share before compression, not the bill.
- **Health:** server uptime, memory, Node and commit; the write queue (waiting, failed tries in a row, dropped since start-up, the last problem); the database's size and its largest tables (partitions summed). The hourly and midnight history comes with backlog item 38.
- **Feeds & tokens:** one card per org with its floor, agents, how long since the feed last spoke, its call-outs (every open one, from any day, and today's acknowledged ones) and when its token was saved, with **Refresh token** (as `/admin/token`, needing `RTM_ADMIN_SECRET`); open browser streams.
- **Data & demo:** this session's data source (the floor switcher's choices, described), the demo keys, queue mapping (when viewing as Admin) and import & replay (off on the live feed).
- **Maintenance:** **Acknowledge all** for the floor being viewed: the developer types `acknowledge` first, as it cannot be undone. Backup and retention still run by hand on CGSPH (item 37).
- **Access:** the Access screen (see "Access").
- **Alerts & testing:** this browser's notification switches, and a sample pop-up for each role, shown only to the developer and never logged.

The Cost Explorer note on Health carries a small flag naming who has to grant the permission, from `NEXT_PUBLIC_AWS_OWNER` (read at build time; "AWS account owner" when unset), so no name is written into this repo.

The figures come from `GET /api/dev/status`, read every 10 seconds while the page is visible. Not built yet: the server's own log, token history, a maintenance action log and developer alerts (see `docs/BACKLOG.md`, item 39).

## Saving a dashboard snapshot

Everyone with the Dashboards tab has **Dashboards → Save snapshot**. It downloads one HTML file holding the call-outs, incidents and teams of that person's span at that moment. The file opens offline; its filters (manager, team, rule, agent, stage, incident status), sortable tables and clickable bars work, and it has no way to write back to the console. It names its data source, and says so when the activity is simulated or replayed.

The file holds agent names and leaves the console's access control once saved, so treat it like an export.

## Importing floor data

Admins and Managers can replay a day of their own data instead of the simulator: **Dashboards → Import floor data**.

The button is only there while the floor is on the simulation (or inside a replay). On the live Genesys feed it is hidden, and `POST /replay` and `POST /import/validate` answer 403.

1. **Download template** gives `RTM_floor_data_template.xlsx` (built on request by `lib/import/xlsx.ts`). It has instructions and a sample day, so it runs as downloaded.
2. Fill it in and upload it. The file is checked first and the dialog lists every problem, or a summary and any warnings.
3. **Start replay** runs the day through the rules engine at 60× (a nine-hour shift takes about nine minutes). Only the session that started it sees it; **Exit replay** returns to the live floor.

| Sheet | Required | Columns | Unlocks |
| --- | --- | --- | --- |
| Roster | Yes | Agent Name, Team, Team Lead, Manager, LOB\*, Adherence %\* | Agent grid, role scoping, My View |
| Agent Status | Yes | Agent Name, Status, Start Time, Transferred\* | State timers, strikes, nudges, incidents, Short call, Transfer rate |
| Holds | No | Agent Name, Hold Start, Hold End | Long hold |
| Queue Intervals | No | Interval Start, Calls Waiting\*, Service Level %\*, ASA (s)\*, Abandon %\* | Queue tiles and the three queue rules |

\* optional column. One file is one shift. Times are used exactly as written, with no timezone conversion. Statuses can be the seven console states or Genesys names ("On Queue", "After Call Work", "Meal"), which are mapped by `guessState()`. The Queue Intervals sheet accepts the all-queues totals from a Genesys queue performance export, including its 0–1 fractions.

A raw Gencloud agent-status CSV still works in the same dialog, with column and status mapping, but it carries statuses only: no org, holds or queue data.

Validation and the sheet contract live in `lib/import/floor.ts` (pure, tested in `floor.test.ts`).

## Queue mapping

The agent grid groups agents **Tower → Sub-tower → LOB → Queue**, with each level's calls in queue, SL, ASA and abandon rolled up weighted by calls. The grouping comes from the WFM queue-to-LOB workbook. Until one is uploaded, every queue shows under **Unmapped**.

Only an Admin can upload it: **Queue mapping** in the agent grid's header. It works on every floor.

The mapping is also **the list of queues the live feed watches**. Each mapped queue is found by name in the token's Genesys org, and queues from another org (US West, with a US East token) are skipped. When an upload changes the set of queues, the live feed reconnects to watch the new set. The floor, ledger and strikes are kept, and the roster reloads in the background. With no mapping uploaded, the feed falls back to the saved view (`RTM_VIEW_CONFIG_ID`).

- The file is the `.xlsx` WFM sends. It needs a sheet named "Queue-to-LOB mapping" with the columns Tower, Sub-tower, LOB and Queue (Region and Org are read when present). Queue names match Genesys ignoring case and surrounding spaces.
- An upload **replaces only the towers in the file** and keeps every other tower, so each tower's owner can send their own sheet.
- The dialog reports the queues stored, the towers replaced, watched queues that are still unmapped, skipped rows and duplicate queues (the first row wins).
- The mapping is stored in `queue_lob_map` with PostgreSQL, or in `.rtm/queue-map.json` (gitignored) without; the first start with a database copies an existing file in. It reaches every open console without a reload. The workbooks hold staff names: never commit them.

## Architecture

```
 Gencloud / NiceIEX ──► FeedSource ──► Engine (server, in memory) ──► /api/stream (SSE) ──► Zustand store ──► React screens
   (or SimFeed, CsvReplayFeed)             ▲                                                                        │
                                           └────────── /api/* mutations (PERMS checked) ◄───────────────────────────┘
```

- **The engine runs on the server.** One runtime per Genesys org runs each floor, and each person's console follows the floor they chose. A feed pushes agent states, queue metrics and heartbeats in; the engine owns the shift clock, state timers, strikes, ledger and incidents, and evaluates every rule once a second.
- **The browser only renders.** It holds a store fed by the stream and sends mutations to the API. Nothing is computed client-side that affects business state.
- **Everything is scoped on the server.** Each route resolves the caller's role and span, checks `PERMS`, and only returns data inside that span.
- **A replay is private to the session that started it.** It gets its own engine, so reviewing a past day never disturbs the live floor. It shares the live rule configuration.

### Diagrams

Open these in a browser. They are generated, so re-run the tools after design changes and commit the new output.

- `.archify/rtm-architecture.html`: runtime architecture (feeds, server runtime, rules engine, in-memory store).
- `.archify/rtm-dataflow.html`: from ingestion to the store.
- `.archify/rtm-datatable-flow.html`: from ingestion to the proposed PostgreSQL tables.
- `.archify/rtm-erd.html`: the 20 proposed tables from `docs/data-architecture.md`.
- `graphify-out/graph.html` and `GRAPH_REPORT.md`: code dependency graph. Refresh it with `graphify update .`.

The `.json` file next to each Archify diagram is its source.

### Layout

```
app/
  (console)/layout.tsx            Dev bar (development only), navbar, context bar, footer, toast stack, nudge host
  (console)/{console,my-view,dashboards,rules,ledger}/page.tsx
  (console)/developer/            The Developer area (rtmdevs only): layout plus one page per section
  api/                            Route handlers (see API reference)
lib/
  types.ts                        Shared types, including the stream message shapes
  engine/rules.ts                 Rule definitions, agent tests, evaluate, my targets
  engine/escalation.ts            fire(), strikes, the 3× rule, openIncident()
  engine/scope.ts                 PERMS, span scoping, who may acknowledge or comment
  engine/engine.ts                Clock, timers, feed ingestion, actions
  engine/engine.test.ts           Unit tests
  feed/FeedSource.ts              The adapter interface
  feed/GencloudFeed.ts            Production adapter (stub)
  feed/SimFeed.ts                 Floor simulator
  feed/CsvReplayFeed.ts           Historical replay at 60× (CSV or imported workbook)
  import/floor.ts                 Template contract and validation
  import/xlsx.ts                  Reads uploads, builds the template (exceljs)
  csv/parse.ts, csv/export.ts     CSV import and exports
  server/runtime.ts               Engine + feed + 1s timer; org runtimes, and per-session replay, simulator and demo
  server/session.ts               Who is calling (the signed-in session; auth/ holds CGSAuth, sessions and limits)
  server/guard.ts                 authorize() / authorizeFor(flag) used by every route
  server/snapshot.ts              Builds the scoped stream messages
  client/store.ts                 Zustand store and the EventSource connection
  client/api.ts                   Fetch wrappers for every mutation
  ui/palette.ts                   Status colors and the tab list
  env.ts                          The only reader of process.env: checks every setting at start-up
  db/                             Kysely client, connection URL, generated schema, migrations
  store/                          Store interface: memory and PostgreSQL (rule versions)
  server/store.ts                 Opens the store at boot and loads the rules
  server/devStatus.ts             What the Developer area reads: feeds, tokens, streams, write queue, database
  client/devStatus.ts             Polls it while the page is visible and turns changes into log lines
instrumentation.ts                Runs boot() once before the server takes a request
tools/db/                         Scripts behind the db:* commands
components/
  ui/                             Buttons, FilterChip, LogoLockup, DataTable, KpiTile, Toggle, StatusPill
  chrome/                         ConsoleShell, Navbar, ContextBar, ToastStack, NudgePopup, CsvImportDialog
  console/                        AgentCard, TreeGroup, AgentGridToolbar, QueueMapDialog, TriggerCard (+ Ladder), IncidentTiles
  rules/                          RuleRow
  dev/                            The Developer area's sections and their dark-styled parts (ui.tsx)
```

`lib/engine`, `lib/csv` and `lib/types.ts` have no server or browser dependencies and are imported by both sides.

## Backend work

### 1. Gencloud feed adapter

Implemented in `lib/feed/GencloudFeed.ts`. It establishes a WebSocket connection to Gencloud Notifications API and ingests agent presence/routing state and queue metrics.

#### Run instructions

1. **Environment:**
   - `GENESYS_TOKEN`: hand-grabbed supervisor bearer token from the browser DevTools Network tab. Grab it from the Authorization header of any api.mypurecloud.com request. Short-lived (typically 8 hours). On bootstrap failure (e.g., expired token), the feed stays silent; paste a fresh token on `/admin/token`.
   - `GENCLOUD_API_BASE`: e.g., `https://api.mypurecloud.com`
   - `RTM_VIEW_CONFIG_ID`: saved "CSBDProviderData" view ID (default: `9c9f8fd2-acab-4282-9442-ddba152f9c18` for the 90-queue voice-floor view). Only used until a queue map is uploaded.
   - To see every queue the token can read, with its ID, run `node tools/list-queues.mjs`. It writes `.rtm/genesys-queues.csv` (queue ID, name, division, member count, and whether the view watches it; gitignored, since queue names and IDs are internal). To watch more queues, add them to the queue map (or, with no queue map, to the saved view in Genesys and restart).

2. **Start the dev server:**
   ```bash
   npm run dev        # http://localhost:3000
   # Or choose a port:
   npm run dev -- -p 3001
   ```

3. **What you see:** Live agents and queues from the watched view. Agent states (Available, On Call, Outbound, Aux Break, Aux Personal, Offline) and queue metrics (calls in queue, service level, ASA, abandon %) update in real time. Each agent's current state is loaded at startup, then kept current by the WebSocket. Queue tiles fill within seconds; the agent grid takes about 2.5 minutes, because the watched view's 90 queues hold 580 pages of members (Genesys caps pages at 100) and those requests are paced to 4 a second, dropping to 1 a second for a minute after any 429. Unpaced, the burst got the token rate-limited, stalled the queue poll and raised a false "Gencloud not responding" at every start.

#### How Genesys states map

Genesys sends presence (written "On Queue", "Break", "Busy") and routing status separately. `lib/feed/gencloud/state.ts` combines them; the routing status wins:

| Genesys | Console |
| --- | --- |
| Presence Offline | Offline |
| After-call work pending on the agent's call, and no other call connected (routing stays INTERACTING through ACW) | ACW |
| Routing INTERACTING (an ACD call) | On Call |
| Routing COMMUNICATING (a non-ACD call, such as a callback) | Outbound |
| Routing IDLE, or presence On Queue | Available |
| Presence Break or Meal | Aux Break |
| Routing NOT_RESPONDING, or any other logged-in presence (Available but off queue, Busy, Away, Meeting, Training, Idle) | Aux Personal |

This is the working mapping until WFM agrees the list (data-architecture.md, decision 5). Scheduled Meeting and Training count as Aux Personal, so they can raise Unscheduled Aux.

#### V1 scope and gaps

**Live now:**
- Agent state as above (triggers Aux, Offline, Long Call, Outbound and related escalation rules)
- The connect snapshot reads everyone's presence in bulk (`/api/v2/users/presences/purecloud/bulk`, 50 a request, about a tenth of the data of the users lookup) and routing status only for agents not Offline (Genesys has no bulk routing read; routing is OFF_QUEUE for anyone logged out).
- Time in state survives a restart: the connect snapshot gives each agent the time already spent in their state (routing `startTime` for On Call, Outbound and Available; presence `modifiedDate` for Break, Aux and Offline). Only a call keeps its real start; any other state counts from midnight US Eastern at most, since Genesys reports an account that has not logged in for months as Offline since its last logout. Rules the agent is already past are marked as fired without call-outs, so a restart does not flood the floor; the next episode fires as usual.
- The roster is the active members of the watched queues. Genesys keeps deactivated accounts as queue members (1,038 of the 2,743 in the default view), sending a stub user with no account state; the feed checks those against the users lookup, which returns only active users, and leaves the rest out. If that check fails, they are kept. Accounts with no login in 30 days (`dateLastLogin` on the member record) are left out too: Genesys keeps them active and on their queues, and 131 in the default view had been offline for over a month on 9 Oct 2026.
- Queue metrics, weighted by calls across the watched queues: calls in queue, service level % since midnight US Eastern (the aggregates' `oServiceLevel`), ASA seconds, abandon %. Service level shows "—" and raises nothing until a call is counted.

- Calls, from the watched queues' conversation topic (`v2.routing.queues.{id}.conversations`, one more notification channel; `lib/feed/gencloud/conversations.ts`):
  - **Call end and transfer:** the agent's call going connected -> disconnected, with `disconnectType` (`transfer` counts toward Transfer rate). Its length, connect to disconnect, drives Short call.
  - **Hold:** `held` and `startHoldTime` on the call start and stop the Long hold timer.
  - **After-call work:** `afterCallWork.state` `pending` (from the disconnect) until `complete` or `skipped`. Shown as ACW, which drives Extended ACW.
  - A call first seen on hold or in ACW (under way when the console connected) carries its real time over and raises nothing for limits already passed.
- AHT is Genesys's handle time per agent since midnight US Eastern: `tHandle` (talk, hold and after-call work) from the conversation aggregates grouped by user, on the watched queues. Polled once a minute (the response is about 330 KB at midday). An agent with no handled call yet today keeps the estimate from the calls the console sees.

**Not yet live:**
- Calls on queues outside the watched view are not seen, so an agent in ACW from such a call still shows On Call.
- Shift adherence tracking. Adherence comes from NICE IEX, not Genesys workforce management.

**Org model (v1 simplification):**
- One team per queue. Team Lead and Manager cells show blank; real org hierarchy is a later mapping task.

**Authentication (v1 simplified):**
- Hand-grabbed short-lived bearer token. Production OAuth (client credentials) is a later task.

### 2. Sign-in

Built on `feat/cgsauth-sign-in` (not yet merged or deployed); see [Sign-in](#sign-in) for how it behaves. `readSession()` in `lib/server/session.ts` returns the signed-in person's `Session` (`{ sid, me, view }`), a `Denied` object (signed in but not let onto the floor), or `null`. Everything downstream (`authorize()`, scoping, the stream) depends only on that.

- `lib/server/auth/` holds the CGSAuth client (`cgsauth.ts`), the sign-in flow (`login.ts`), sessions (`sessions.ts`), the rate limits (`limits.ts`) and the cookie rules (`cookie.ts`). Sessions live in `app_session`. Two migrations must run before the deploy: `1794190000000_sign_in` (that table, and `audit_event.actor_domain_id`) and `1794190000001_push_signed_in` (desktop-alert subscriptions now carry `domain_id` and `session_hash`; it deletes the saved ones, so each browser registers again).
- `who` is the person's uid on the floor being viewed. `resolveView()` still snaps an unknown uid onto the first person for a role. A developer's "View as" can reach that, and so could anyone whose stream outlived a floor change, which is why `/api/stream` ends a stream when its session's floor or view changes, and checks the person again about every five minutes (`lib/server/streamLife.ts`). While nothing about them changed the stream stays open, so nothing is sent again; otherwise it ends, and the browser reconnects and is identified afresh.
- Still to do: CSRF protection beyond SameSite=Lax; a screen to edit the Admin and Senior lists; CGSPH egress to Atlas and the production CGSAuth address; regenerate `lib/db/schema.ts` and run the migrations up, down and up plus the PostgreSQL integration suite on a real database (none ran in development); an end-to-end browser sign-in with a real account.

### 3. Persistence

All state lives in one object per engine (`EngineState` in `lib/engine/escalation.ts`): rules, ledger, incidents, agents with their strikes. With `PERSISTENCE_MODE=postgres`, rules are loaded from PostgreSQL at start-up and every edit is saved as a new `rule_version`; a restart still clears the shift. The plan for the rest is in `docs/backend-guide.pdf` and `docs/data-architecture.md`.

- Run it as **one long-lived Node process**. Serverless or multi-instance hosting will not work as is: each instance would run its own engine.
- Every state change goes through a small set of functions, which are the places to add writes: `fire()` and `openIncident()` in `escalation.ts`, and `ack`, `ackAll`, `comment`, `invAction`, `setThr`, `setSev`, `setRoute`, `setOn` in `engine.ts`.
- To scale out, keep one engine process and fan the stream out through a broker, or move engine state to a shared store.

### 4. Smaller items

- **Incident draft:** `onDraft` in `app/(console)/console/page.tsx` only shows a toast. Wire it to the incident-report form.
- **Replay runtimes** are capped at 8 at once (oldest evicted) and otherwise live until the user exits. Add an idle timeout if that matters.
- **Upload limit** is 10 MB (`lib/server/upload.ts`).

## API reference

All routes are under `/api`. Errors are `{ "error": string }`. Every route except those marked open answers **401** when there is no session (`/api/desktop/*` uses its own key instead); **403** when the role lacks the permission.

| Route | Who | Request | Response |
| --- | --- | --- | --- |
| `GET /session` | signed in | | `{ view, viewAs }`. `viewAs` is true for a developer (`rtmdevs`). |
| `POST /session` | developer (`rtmdevs`) | `{ role, who? }` | `{ view }`. 400 unknown role, 403 for anyone else. |
| `GET /session/states` | developer (`rtmdevs`) | | `{ states }`: every agent's current state by name, for the "View as" person search. Not scoped. |
| `GET /stream` | signed in | | Server-sent events, see below |
| `GET /access` | developer (`rtmdevs`) | | `{ admins, seniors, history, managedIn: "cgsone" \| "settings" }`; a person is `{ domainId, name, source: "cgsone" \| "settings" }`; `history` is the last 100 changes, newest first, or empty with `historyUnavailable` during an outage. 403 not an Admin, 503 CGS One cannot be reached and nothing was ever read. |
| `POST /access` | developer (`rtmdevs`) | `{ domainId, role: "admin" \| "senior" }` | the updated lists. 400 invalid ID or role, 403 not a developer, 404 "Associate not found", 409 already in the group, 500 the change could not be recorded (not applied), 503 CGS One unreachable or not connected (settings mode). |
| `POST /access/import` | developer (`rtmdevs`) | multipart, `file`: a CSV of `domain id,role` | `{ rows, page }`: `rows` is what happened to each row, `{ line, domainId, name, role, outcome: "added" \| "skipped" \| "rejected" \| "failed", reason, warning }` (`warning`: on leave), and `page` the updated lists. 400 not a .csv, wrong headers, no people or over 2,000 rows, 403 as `POST /access`, 413 over 256 KB, 503 nothing was changed. |
| `POST /access/import/preview` | developer (`rtmdevs`) | as `POST /access/import` | `{ rows }`: what the import would do, with `outcome: "ready" \| "skipped" \| "rejected"`. Changes nothing. Refusals as `POST /access/import`. |
| `DELETE /access` | developer (`rtmdevs`) | `{ domainId, role }` | the updated lists. 400 invalid ID or role, 403 not a developer or a fallback Admin, 404 not in the group, 409 "There must always be at least one Admin.", 500 / 503 as above. |
| `GET /rules` | roles with the Rules tab | | `{ rules, canEdit }` |
| `PATCH /rules` | `rulesEdit` | `{ id, thr?, sev?, route?, on? }` | `{ rule }`. 404 unknown rule, 400 invalid value. |
| `POST /instances/:n/ack` | Console roles in span; an agent for their own | | `{ instance }`. 404 if outside the span. |
| `POST /instances/ack-all` | developer (`rtmdevs`) | | `{ count }`. Called from the Developer area's Maintenance section, after the developer types a confirmation word; Admins lost it on 16 Dec 2026. |
| `GET /dev/status` | developer (`rtmdevs`); a session, no running floor needed | | `{ at, server: { startedAt, rssMb, heapMb, node, commit, store }, orgs: [{ org, name, region, token, tokenSavedAt, running, feed, staleFor, agentsLoading, agents, open, acked }], streams: { open, opened, sent: [{ day, bytes }] }, writes: { queued, failing, dropped, lastProblem } \| null, db: { bytes, tables: [{ name, bytes, rows }] } \| null, dbError }`. `writes` and `db` are null on the memory store. Never cached. 403 not a developer. |
| `POST /instances/:n/comment` | the agent it belongs to | `{ text, ack? }`, text 1–140 chars | `{ instance }` |
| `GET /incidents` | Dashboards tab | `?page=&size=&q=&queue=` | One page of the investigation register in the caller's span, newest first: `{ rows, matching, total, slice }`. `size` is 25, 50 or 100. 403 without the tab. |
| `POST /incidents/:inc` | `invAct`, in span | `{ action: "start" }`, `{ action: "reopen" }` (back to Open), `{ action: "record", disposition }` or `{ action: "close" }` | `{ incident }`. 409 wrong status, or closing with no disposition or with "Pending Investigation" recorded. |
| `GET /export/ledger` | `export` | | `RTM_instance_ledger.csv` |
| `GET /export/incidents` | `export` | | `RTM_investigation_register.csv` |
| `GET /export/snapshot` | roles with the Dashboards tab | | `RTM_dashboard_snapshot_<date>_<time>.html`: the caller's Dashboards screen as one read-only file with working filters (`lib/snapshot/dashboard.ts`) |
| `GET /import/template` | `replay` | | `RTM_floor_data_template.xlsx` |
| `POST /import/validate` | `replay`, not on the live Genesys feed | multipart: `file` (.xlsx) | `{ summary, warnings }`, or 400 `{ error, errors[] }` |
| `GET /floor` | signed in | | `{ floor, orgs: [{ org, role, connected }], canPrivateFloors }`: the caller's floor and what they may choose. A session turned away ("starting", no access) gets `floor: null`, `orgs: []`. |
| `POST /floor` | signed in | `{ floor: "commercial" \| "gbd" \| "specialty" \| "ingenio" \| "caremore" \| "sim" \| "demo" }` | `{ feed, genesysOrg, realNames }`. Changes only the caller's floor and reconnects their stream. An org must be one of the caller's (Admins and Senior Leaders: any); `sim` and `demo` need a developer (a member of `rtmdevs`, whatever their role or the role they view as) and start the session's own private floor (at most 4 at once). Audited as `floor.choose`. Replaces `POST /feed`. |
| `POST /login/check` | anyone (open) | `{ domainId }` | `{ ok: true, domainId, initials }` when the ID would get in. 404 not found (or not on this floor), 429 over the limit, 503 starting or CGSAuth unavailable. |
| `POST /login` | anyone (open) | `{ domainId, password, next? }` | `{ ok, next }` and the `rtm_session` cookie. 401 wrong password, 403 temporary password, 404 not found, 423 locked, 429 over the limit, 503 starting or CGSAuth unavailable. The texts are in `lib/server/auth/login.ts`. |
| `POST /logout` | anyone (open) | | `{ ok: true }` always, even with a stale cookie. |
| `POST /admin/token` | holder of `RTM_ADMIN_SECRET` (a session-shaped cookie, not a valid session) | `{ secret, token, org? }` | `{ ok, org, who, genesysOrg, queues, forbidden }`. `org` defaults to the caller's viewed org, else Commercial. The secret gates the save; the proxy still needs a session-shaped cookie. Saving starts that org if it was not running. 401 wrong secret; 400 empty or rejected token, or a token that cannot find the watched queues or read their statistics (another user's saved view, a different org, missing permission); 502 Genesys unreachable. Saves the org's token and reconnects its Gencloud feed. |
| `POST /replay` | `replay`, not on the live Genesys feed | multipart: `file` (.xlsx template, or .csv with `cols?`, `smap?` JSON strings) | `{ view, replay }`. 400 `{ error, errors[] }`, 413 over 10 MB. |
| `DELETE /replay` | `replay` | | `{ ok: true }` |
| `GET /push` | signed in | | `{ key }`, the public key to subscribe with, or `null` when push is not configured |
| `POST /push` | signed in | `{ subscription }` (the browser's `PushSubscription`) | `{ ok: true }`. 400 if not a known push service, 503 if not configured. |
| `DELETE /push` | signed in | `{ endpoint }` | `{ ok: true }` |

Instances outside the caller's span return 404, not 403, so their existence is not revealed.

### Stream

`GET /api/stream` sends `data: <json>\n\n` frames. Types are `InitMsg` and `TickMsg` in `lib/types.ts`.

- The first frame is `type: "init"`: the viewer, the teams in span, the whole scoped ledger, and (View as only) the people directory for the selector.
- Then one `type: "tick"` per engine second, plus one immediately after any mutation. Each carries the clock, feed status, queue, rules, all agents in span, **each agent's incident counts when they changed** (the incidents themselves come from `GET /incidents`), **only the ledger rows that changed** (matched by `n`), and any toasts and nudges for this viewer.
- A dropped connection reconnects by itself and gets a fresh `init`.
- The client must reconnect after the role, person or replay state changes; `lib/client/api.ts` does this.
- Toasts for call-outs go only to leaders with that call-out in span. A nudge goes only to the agent it is about: leaders never see one, and none are sent during a replay.

### Desktop alerts

Whatever the console pops up for a person is also raised as a system notification: nudges for the agent, and for leaders the call-out toasts of their span, so they are seen when the console is not on screen. "Enable desktop alerts" in the context bar asks for the browser permission once per browser.

- **Web Push** (`lib/server/push.ts`, `public/sw.js`): the live runtime pushes each nudge and call-out to the subscriptions of the people it is in scope for. This works with the browser minimized, and with it closed where the browser still receives push (Edge on Windows; Chrome while it runs in the background). Pushes expire after 60 seconds so a stale nudge never appears later.
- **Hidden-tab fallback** (`lib/client/alerts.ts`): an open but hidden tab raises the same notification from the stream, for networks that block the push services. Both use the tag `rtm-<n>`, so each call-out shows once.
- The alert carries the same wording as the in-page nudge or toast; a leader's alert adds the team on a second line. Windows draws the notification itself, so its layout and colours cannot follow the console's.
- "Got it" and "Acknowledge" act without opening the console. A nudge has "Got it" (acknowledges) and "Send reason", which brings the console forward with that nudge's pop-up and the cursor in its reason box (Chrome on Windows does not let anyone type inside a notification). A leader's alert has "Acknowledge" and "Open console". Browsers allow two buttons, so "On a case, 2 min" is left out: closing the notification does the same.
- Allowing desktop alerts never replaces the in-page ones. An agent's unacknowledged nudge is shown again when they open the console, and a toast's 8 seconds only count while the tab is on screen.
- Needs HTTPS (localhost is exempt). Subscriptions are saved in `push_subscription`, bound to the signed-in Domain ID and the session that registered them. They are deleted on sign-out and when a session ends or expires.
- Replays never raise desktop alerts.

### Permissions

`PERMS` in `lib/engine/scope.ts` is the single source. The UI hides what a role cannot do and the API enforces it.

| Role | Tabs | Scope | Rules edit | Investigations | Exports | Ack all | Incident tiles | Replay | Data source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Admin (WFM) | Console, Dashboards, Rules, Ledger | All teams | yes | yes | yes | yes | yes | yes | yes |
| Senior Leader | Dashboards | All teams | no | no | no | no | no | no | no |
| Manager | Console, Dashboards, Rules, Ledger | Their teams | yes | yes | yes | no | yes | yes | no |
| Team Lead / AM | Console, Dashboards, Ledger | Their team | no | no | no | no | no | no | no |
| Agent | My View | Self | no | no | no | no | no | no | no |

Queue and floor call-outs are visible to every leader role and never to agents.

## Business rules

The engine is a TypeScript port of the design prototype's `rtm-engine.js`.

- **Rule types:** duration (state timer), event (per occurrence: short call), ratio (transfer rate, needs 5 calls), queue (floor metrics), system (feed heartbeat). The 14 defaults are in `defaultRules()`.
- **Duration rules fire once per state episode** and re-arm when the state changes or the value drops back under the threshold. Offline agents are evaluated only by Prolonged offline.
- **Strikes** count per agent, per rule, per shift. Full ladders (`nudge`, `lead`): strike 2 reaches the TL, strike 3 and later reach Ops and open or update incident `INC-2026-NNNN`. At most one open incident per agent per rule. Capped routes (`nudgeonly`, `leadonly`) never climb and never open incidents.
- **Queue and system rules** fire once per breach, re-arm on recovery, and are logged against "Queue" / "Floor".
- **Time** is seconds since midnight everywhere (`t`, `ackT`, `closedT`). On the live feed that is the floor's clock, US Eastern (`lib/floorTime.ts`, `RTM_TIME_ZONE`), not the server's.

### Where this build differs from the prototype

- **Adherence breach and Transfer rate fire once per shift.** The written spec says they never re-arm, but the prototype cleared their fired flag on every state change, so an agent below target collected a new strike on each call. This build follows the written rule and therefore opens far fewer incidents than the prototype.
- **Senior Leader has no Rules tab.** The design README says "read-only for Senior" but `PERMS` and the feature inventory give Senior dashboards only. This build follows `PERMS`. The read-only rendering of the Rules page exists and works if that changes.
- **Replay is per session**, not a replacement of the whole floor.
- **Queue rules run during a replay when the import has queue data.** The prototype always switched them off.
- **Nudges show only in the agent's own view.** The prototype also previewed them on leaders' screens; here a leader first hears of a call-out when it escalates.
- **A call ends only when the feed says so** (`callEnded`), not on any transition out of On Call.

## Frontend notes

- **State:** live data is in the Zustand store (`useConsole`). Filters, expanded teams, drafts and dialog state are local `useState` and reset when you leave the screen.
- **Route guard:** `ConsoleShell` redirects to the first allowed tab when the role cannot open the current one. This is a convenience; the API is the actual boundary.
- **Tokens:** BITS tokens are CSS variables in `app/globals.css`, mapped into the Tailwind theme in the `@theme` block (`text-purple`, `bg-tint`, `rounded-15`, `ring-card`, `num`, and so on). Colors chosen at runtime from engine data are in `lib/ui/palette.ts`.
- **Breakpoints:** `w560`, `sm` (640), `w720`, `w900`, `xl` (1280) drive the navbar's responsive behavior.
- **Line height:** Tailwind's default line heights on `text-xs` to `text-lg` are overridden to `normal` to match the design. Set `leading-*` explicitly where needed.
- **Design rules:** no shadows except toasts and the nudge, no gradients, no entrance animations, sentence case except nav tabs, no emoji.
- **Font:** when the Elevance Sans files arrive, add the `@font-face` to `globals.css`; `--bits-font-brand` already lists it first.
- **Next.js 16:** `AGENTS.md` asks you to check `node_modules/next/dist/docs/` before relying on older conventions. Route `params` are Promises and `cookies()` is async.

## Tests

`npm test` runs the unit tests. `lib/engine/engine.test.ts` covers strike counting, the 3× rule, capped routes, re-arm logic, feed staleness, scoping, the permission table, acknowledge and comment. `lib/import/floor.test.ts` covers the import validation and runs the downloadable template through the engine end to end. `lib/env.test.ts` covers the settings check. `lib/store/postgres.integration.test.ts` runs the migrations and the PostgreSQL store against a real database; it is skipped unless database settings are given, and refuses any database not named `*_test` (the local container creates `rtm_console_test`).

Tests drive the engine through the same `ingest` handlers a feed uses, one `tick()` per second, so they are also the best reference for how a feed adapter should behave. There are no API route or component tests yet.
