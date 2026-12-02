# A floor per person · Design

Date: 2 December 2026. Backlog item 36 (and part of item 11). Branch `feat/floor-per-person`, stacked on `perf/stream-cost` (PR #65), which is stacked on `feat/cgsauth-sign-in` (PR #64).

## Intent

The server has one floor on screen for everyone (`registry.source` and `registry.org` in `lib/server/runtime.ts`), and an Admin's switch changes it for every console. Since sign-in, roles are worked out from that floor and desktop alerts come only from it, so switching to a US West org locks US East people out of the console ("You do not have access to this floor") and stops their pop-ups; switching to the simulator or demo does that to everyone. Make the floor a per-person choice: each signed-in person sees their own org's floor, Admins and Senior Leaders choose an org for themselves only, and the simulator and demo floor become private to a session.

## Goals

- Nobody's console, role or desktop alerts change because someone else chose a floor.
- A person on several orgs' floors gets an **org switcher limited to their orgs**, defaulting to the org where their **role is highest** (decided with the user, 2 December 2026).
- Admins and Senior Leaders can view any org.
- Desktop alerts (Web Push) and the agent desktop app (`/api/desktop`) follow the person across **all** their orgs, whatever they are viewing.
- The simulator and demo floor still work, privately, for whoever starts them.

## Non-goals

- A combined floor across orgs (rejected with the user: it would mean merging engines).
- Two tabs showing two orgs at once (approach B, below); can come later.
- Changing the rules engine, the rules (still shared by every floor), or what each role may see inside one floor.
- Fixing the unreliable agent-to-org mapping in the WFM data (item 11 and memory notes); this design uses Genesys rosters only.

## Anti-goals

- No floor choice may leak into another person's session.
- Never send desktop alerts from the simulator or demo floor (today: demo never alerts; simulator alerts are not logged). Keep that.
- Do not stop an org's feed because nobody is viewing it: its call-outs, strikes and alerts must keep going.

## Approaches

| | Approach | Trade-off | Outcome |
| --- | --- | --- | --- |
| A | **The choice lives in the session.** Stored server-side with the session; every request resolves its floor as replay → private simulator/demo → chosen org | Reuses how replays already pick a floor (`runtimeFor(sid)`); one choice per person, so all tabs show the same floor | **Chosen** (2 December 2026) |
| B | The choice lives in each tab: the stream and every API call carry the org; the server checks access | Two orgs side by side in two tabs; but every route and client call must carry and check it | Rejected for now |
| C | One deployment per org | Total isolation; multi-org people juggle three addresses, shared call-out/incident numbering breaks, operations triple | Rejected |

## Design

### 1. Every org floor runs all the time

At start-up (after `boot()`), start the Gencloud runtime for **every org that has a Genesys token** (Commercial, GBD, Specialty; `/admin/token` per org, or `GENESYS_TOKEN` / `GBD_TOKEN` / `SPECIALTY_TOKEN`) — today they start on first view. **Staggered:** one org at a time, the next once the previous one's roster has loaded (or after a time-out of a few minutes if it never does), so the paced start-up requests of several orgs never stack. An org **without a token is not started** and costs nothing: it shows as "Not connected" and its people are told the console is starting. Saving a token through `/admin/token` starts that org at once (`restartGencloud(org)` / create it if not running).

**Not chosen: loading an org only when someone picks it** (raised and rejected with the user, 2 December 2026): knowing a person's orgs (the switcher and the highest-role default) needs every org's roster, which is most of a feed's start-up cost anyway; and an org that is not running raises no call-outs at all, so its agents would get no nudges (the desktop app never opens the console, so it would never trigger a load) and the shift's strikes would only count from the first view after a restart.

**Cost of one running org** (for reference): a paced burst at start-up (roster and members; a minute or two); then one queue-statistics request every 5 s, one check every 60 s, Genesys notification channels with two topics per agent (about two channels per 1,000 agents), and on our side a rules-engine tick per second (about 1 ms for 1,000 agents) plus the day's ledger in memory (about 100 MB for a large floor late in a shift). Each org has its own token and Genesys organization, so the feeds do not share one request budget; confirm the tenant's limits (item 1) before connecting all three. Their desktop alerts (`pushBatch`) run for **every** org floor, not only the one on screen (the `onScreen() === rt` guard in `liveRuntime()` goes). The simulator's and demo floor's runtimes never send desktop alerts.

### 2. Who someone is, across orgs

`identify()` (lib/engine/identity.ts) today takes one floor. Add `identifyAcross(floors: { org: OrgId; floor: Floor }[], domainId, lists)` returning:
- for listed Admins/Senior Leaders: their role, and **all orgs** as allowed;
- otherwise, per org where `identify` gives a role: `{ org, role, who }`; `null` when no org has them; `"starting"` when no org floor is ready yet and they are on no list.
The **default org** is the one where their role is highest (Manager > Team Lead > agent); ties go to the order of `ORGS`.

### 3. The session's floor choice

`app_session` gains `floor text null`: `null` (follow the default), an `OrgId`, `"sim"` or `"demo"`. `readSession()` resolves:
- the person's orgs and roles (section 2);
- the chosen org if it is one of theirs (Admins/Seniors: any org), else the default org; a stored choice that is no longer allowed is ignored (not deleted, so it comes back if they are on that floor again);
- `me.role` and `me.who` are those **on the floor being viewed**.

`Session` gains `floor: FloorChoice` and `orgs: { org: OrgId; role: Role }[]` (for the switcher). `runtimeFor(sid)` becomes `runtimeFor(session)`: replay → that session's private simulator/demo → that org's Gencloud runtime. `identityFloor()` and `onScreenFloor()` go; the stream, `authorize()`, push and the desktop API use the per-org floors.

Errors: someone on no org's floor and on no list → 403 "You do not have access to this floor." as today; a chosen org whose feed is not ready → 503 starting, as today.

### 4. Choosing a floor

`POST /api/floor` `{ floor: OrgId | "sim" | "demo" }` replaces `POST /api/feed`:
- an `OrgId` must be one of the caller's orgs (Admins/Seniors: any) → saved on the session;
- `"sim"` / `"demo"` only for roles that have `feed` permission today (Admin) → creates or reuses that session's private runtime;
- answers the new floor's summary (as `/api/feed` does) and the stream ends so the browser reconnects onto the new floor (same mechanism as today's floor change, but only for that session's streams).
Audit: `floor.choose` with the actor (replaces `feed.switch`).

### 5. Private simulator and demo

They move from `registry.floors` to a per-session map like `registry.replays`, capped (same `MAX_REPLAYS`-style cap, oldest evicted, stopped on sign-out, session end and the 5-minute purge). Rules changes reach them through `publishAll()` as today. The demo cue routes (`/api/demo/cue`, `demoFloor()`) use the caller's own demo runtime. Imports (`authorizeImport`) check the caller's floor, not a server-wide source.

### 6. Desktop alerts and the desktop app

- **Web Push** (`pushBatch`, lib/server/push.ts): each org runtime's batch goes to subscriptions whose person `identify`s on **that** org's floor, scoped by their role there — so a person on two orgs gets both orgs' alerts. Subscriptions keep binding to the Domain ID and session (unchanged).
- **Desktop app** (`/api/desktop/nudges`, `…/ack`): `openNudges` collects from every org floor; `ackNudge` finds the call-out by number across org floors (Gencloud numbers are unique across orgs: one shared `instanceSeq`). This closes item 31(b) ("only the org on screen is answered").

### 7. The switcher

In the console header where the org pill sits: a small menu listing the person's orgs (name and region, e.g. "Anthem GBD · US West") with their role on each; Admins and Senior Leaders see all three, and Admins also see "Simulator" and "Demo floor". Hidden when the person has only one org and is not an Admin/Senior. The dev bar's data-source radio (`components/chrome/DevBar.tsx`) becomes this per-person choice; its "for everyone" wording goes.

```
[ Anthem GBD · US West ▾ ]
  ● Anthem GBD · US West        Team Lead
    Anthem Specialty · US West  Team Lead
```

### 8. Decisions for the builder (builder's calls, 2 December 2026)

- **Sign-in** (`checkDomainId`, `signIn`) uses `identifyAcross`. Rule for a person on no list: in when any **ready** org has them; otherwise "starting" (503) while any org with a token is not ready yet; otherwise not found. The same rule applies on every request.
- **Default org can change** as more org floors load (a person who is also an agent on a late-loading org): accepted. The default is only used while the session has no stored choice.
- **"View as"** (Admins): after a floor change the view is re-snapped to the new floor with `resolveView`, as replays do today; the `rtm_view` cookie is kept.
- **Who may choose sim and demo:** checked on the **real** role (`me.role === "admin"`), never the view-as role. Org choices for Admins and Senior Leaders also use the real role.
- **Orgs without a token or not yet loaded** are shown to Admins and Senior Leaders in the switcher, marked "Not connected", and may be chosen (they see the existing starting / no-token state, which is how an Admin notices a missing token). Other people only ever see orgs they were identified on, which are loaded.
- **Private sim and demo save nothing** (as the shared ones today: the simulator's call-outs are not saved and the demo writes nothing) and keep their own numbering; they never touch `sharedIncidents` or `instanceSeq`.
- **A private floor that is gone** (evicted by the cap, or a server restart): the session falls back to its default org and its stored choice is reset to `null`; the console shows the org floor (no error).
- **Admin routes:** `/api/admin/token` keeps taking an explicit `org` and defaults to the caller's viewed org (not a server-wide one); `/api/admin/queue-map`'s "unmapped watched teams" check covers every org floor; `restartGencloud(org?)` is unchanged.
- **Cutover:** `POST /api/feed` is removed (old tabs reload after the deploy, which happens outside floor hours); `registry.source`, `registry.org`, `bootActiveOrg()` and the `activeOrgChanged` writes go; past `feed.switch` audit rows stay as history; new choices are audited as `floor.choose`.

## Constraints

- Up to three Genesys feeds running at once (only those with a token): check the Genesys limits (item 1's open decision) before connecting all three. US West (GBD, Specialty) has no saved Genesys view (`RTM_VIEW_CONFIG_ID` is Commercial's), so those orgs take their queue lists from the uploaded queue mapping, and need their own tokens.
- CPU: up to three live floors plus private simulators; `npm run bench:stream` gives the per-floor stream cost (item 35).
- Migration: `app_session.floor` (nullable, so existing sessions follow the default).
- The org remembered across restarts (`activeOrgChanged`) is replaced by per-session choices; a fresh session follows its default.

## Testing

- Unit: `identifyAcross` (one org, two orgs with different roles → default is the higher role, listed Admin → all orgs, nobody → null, nothing ready → starting); floor resolution (chosen allowed, chosen not allowed → default, Admin any org); `/api/floor` rules; private sim/demo cap and cleanup; push across orgs (a person on two orgs gets both orgs' nudges; an org's batch never reaches someone not on it); desktop app across orgs.
- The stream equivalence test (lib/server/streamEquivalence.test.ts) still passes per floor.
- Browser: the switcher for a one-org person (hidden), a two-org person, an Admin; choosing the simulator does not change another session.

## Left to the builder

File layout; how the per-org runtimes are started at boot; the cap number for private floors; the exact header placement and styling of the switcher.
