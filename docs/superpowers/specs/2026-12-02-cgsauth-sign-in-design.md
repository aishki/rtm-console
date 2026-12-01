# CGSAuth sign-in · Design

Date: 2 December 2026. Closes backlog item 2 (sign-in and roles) and item 23 (audit by role only); touches item 19's `TODO(SSO)`.

## Intent

Today anyone who knows the shared console password (`RTM_SITE_PASSWORD`) gets in and can pick any role with "View as". Replace that with a real sign-in: each associate signs in with their Domain ID and the same password as their CGS One App account (CGSAuth), and the console works out who they are and what role they have. This makes scoping real (a Team Lead sees only their reports), makes the audit trail name a person, and lets desktop alerts follow the signed-in person.

## Goals

- One sign-in screen at `/`, built to the Figma design "RTM Console Logo" (page "Sign in", flows *Sign in*, *Error: unknown Domain ID*, *Error: wrong password*, and their *Mobile:* versions).
- Passwords checked against CGSAuth exactly as cgsone-next-ui checks them, sharing its lockout counter and its login audit log.
- Role from the backlog plan (item 2), worked out from the live floor.
- Sign-out.

## Non-goals

- Registering, resetting or changing passwords, and emailed one-time codes: these stay in CGS One App.
- Privacy notice, sidebar, app roles and other cgsone session extras.
- A screen to edit the Admin and Senior Leader lists (env vars for now).
- Linking Managers to Towers (items 22 and 25).
- Any change to `/api/desktop`: it keeps its own key (`X-RTM-Key`) and stays outside sign-in.

## Anti-goals

- Never store, log or return a password or a password hash. The console only reads the hash to compare.
- Never write to CGSAuth beyond the two shared collections below (`loginthrottles`, `loginauditlogs`).
- A CGSAuth outage must not sign out people who are already in.
- Do not let sign-in lock out a whole floor: rate limits are per IP **and** Domain ID, as in cgsone, because a site shares one egress IP.

## Decisions taken (with the user, 2 December 2026)

1. **Sign-in replaces the password wall.** `RTM_SITE_PASSWORD`, `lib/server/gate.ts`, `POST /api/unlock` and the lock screen go. `proxy.ts` now checks the session cookie instead. `/api/desktop/*` stays open to the proxy and checks its own key.
2. **Approach A: our own sign-in**, no NextAuth. The plain `mongodb` driver reads CGSAuth; `bcryptjs` compares; a random session ID in an HttpOnly cookie points at a row in a new PostgreSQL table.
3. **Lockout and audit are shared with cgsone** in CGSAuth's own collections, so wrong passwords on either app count toward the same lock.
4. **UI from the Figma design**, two steps.
5. **Who gets in is the backlog plan; location does not matter.** The CGSAuth `location` field is not checked, despite the design's footer text.

## Approaches considered

| | Approach | Trade-off | Outcome |
| --- | --- | --- | --- |
| A | Own sign-in: Mongo read + bcrypt, server-side session in PostgreSQL | Two small dependencies; fits `gate.ts`/`readSession()`; sessions revocable by deleting a row | **Chosen** |
| B | NextAuth credentials provider, copied from cgsone | Most reuse on paper, but cgsone runs NextAuth v4 on an older Next; this repo is on Next 16 and v5 is beta; JWT sessions need extra revocation code | Rejected |
| C | Call cgsone's sign-in over HTTP | Console never sees hashes, but no such endpoint exists for other apps | Rejected |

## CGSAuth: what is read and written

Connection string `MONGODB_URI_CGSAUTH` (already in local `.env.local`, copied from cgsone-next-ui's local env). Collection names follow Mongoose's pluralisation in cgsone; the builder confirms them against the database before relying on them.

| Collection | Use | Fields |
| --- | --- | --- |
| `associates` | read | `domainId`, `firstName`, `lastName`, `active`, `disabled` |
| `associatecredentials` | read | `domainId`, `password` (bcrypt), `passwordChangedAt` |
| `loginthrottles` | read and write | `domainId`, `passwordFailures`, `lockedUntil` (same semantics as cgsone's `services/auth/passwordLockout.js`: on the 10th consecutive failure set `lockedUntil = now + 15 min` and reset the count). A success clears exactly what cgsone's `clearPasswordFailures` clears, OTP counters and locks included |
| `loginauditlogs` | write, best effort | `domainId`, `method: "password"`, `channel: null`, `outcome`, `ip`, `userAgent`, `createdAt`, plus `app: "rtm"` so rtm's rows can be told apart |

Outcomes reuse cgsone's `LOGIN_OUTCOME` strings for success, bad password, locked and rate limited, so the two apps' rows read the same. The constants (`10` failures, `15` minutes, outcome strings) are copied, not imported; a comment names the cgsone source file so they can be kept in step.

A Domain ID is normalised as cgsone does (`coerceDomainId`: trim, upper-case, then the same format check).

## Who gets in, and with what role

Worked out from the Domain ID on **every request**, from the floor on screen (`rt.engine.S`), not saved at sign-in. So a role follows Genesys changes during the day, and the backlog's "role lags until the next sign-in" caveat goes away.

In order, the first that matches wins:

1. Domain ID in `RTM_ADMIN_IDS` → **Admin**.
2. Domain ID in `RTM_SENIOR_IDS` → **Senior Leader**.
3. Find the Genesys user(s) on the floor whose name ends in that Domain ID (`domainIdOf`). If any is a Manager (`peopleFor(floor, "mgr")`) → **Manager**; else a Team Lead (`peopleFor(floor, "tl")`) → **Team Lead**; else an agent on the floor → **Agent**. `who` is that person's uid.
4. Otherwise: **no access**.

`RTM_ADMIN_IDS` and `RTM_SENIOR_IDS` are comma-separated Domain IDs in the server env (decided here as the builder's call; a screen can come later).

- **Step 1 (Domain ID)** says "We could not find that Domain ID. Check it and try again." both when CGSAuth has no active, enabled associate with it and when rule 4 applies. The design's wording is kept as is.
- **A signed-in person who later stops matching** (left the floor, or the org on screen changed): their next request gets 403 with "You do not have access to this floor." and the page shows that with a Sign out button. The session is not deleted, so they are back in if the floor changes back.
- **Floor not loaded yet** (just after a restart, before the saved roster or the feed has filled the floor): rules 1 and 2 still work. For everyone else `check` and `login` answer 503 "The console is starting. Try again in a minute." (Builder's call.)
- **Which floor decides the role (builder's call):** the floor on screen for the whole server (`onScreen()` in `lib/server/runtime.ts`: the live org's floor, or the simulator or demo floor when an Admin has switched the source), **never a session's private replay**. During a replay the role stays as it was; `who` is then snapped onto the replay's people by `resolveView`, as today, so a Manager who starts a replay keeps their Manager rights and can always exit it. On the simulator or demo floor, people with no match there get 403 like anywhere else; Admins use "View as" to present.
- **One Domain ID, several Genesys users (builder's call):** take the highest role among them (Manager, then Team Lead, then agent), and within that the first uid in name order. The desktop API keeps its own set-of-uids matching.
- **Temporary passwords (builder's call):** a credential with `mustChangePassword: true` is refused at step 2 with "Your password is temporary. Change it in CGS One App, then sign in here." (403). A temporary password must not become a lasting way into the console.

### "View as"

Stays, but only for Admins, and only when `NEXT_PUBLIC_VIEW_AS=1`. A signed-in Admin can view as any role and person, as today. For everyone else `POST /api/session` refuses and the selector is not sent. The view is kept per session (the `rtm_view` cookie as today), and the audit records the signed-in Admin, not the person viewed as.

## Sessions

New PostgreSQL table `app_session` (Kysely migration):

| Column | Type | Notes |
| --- | --- | --- |
| `session_hash` | text, PK | SHA-256 of the cookie value; the raw value is never stored |
| `domain_id` | text | normalised |
| `name` | text | "First Last" from CGSAuth, for the header |
| `created_at` | timestamptz | |
| `expires_at` | timestamptz | `created_at + 12 h` (one shift, as the wall had) |
| `checked_at` | timestamptz | last CGSAuth re-check |
| `ip`, `user_agent` | text | for the audit trail |

- Cookie `rtm_session`: 32 random bytes, base64url, `HttpOnly`, `SameSite=Lax`, `Secure` behind HTTPS (same test as `unlock`), `Path=/`, `Max-Age` 12 h. Fixed expiry; no sliding.
- **Re-check:** at most every 5 minutes per session, the server re-reads `associates` and `associatecredentials`. The session ends if the associate is no longer active, is disabled, or `passwordChangedAt` differs from the value seen at sign-in (kept on the session as `pwd_changed_at`; the same stamp comparison cgsone uses, so clock skew between servers does not matter). If CGSAuth cannot be reached the check is skipped (fail open), as cgsone does.
- **Sign-out** (`POST /api/logout`) deletes the row and clears the cookie. Expired rows are deleted at start-up and once an hour.
- **`readSession()`** returns `{ sid, view, domainId }` where `sid` is the session hash (so replays stay private per session, as `runtimeFor(sid)` needs) and `view` comes from the role rules above.
- **Proxy:** `proxy.ts` runs on the edge-style proxy, which cannot query PostgreSQL. It checks only that a well-formed `rtm_session` cookie is present: pages without one redirect to `/?next=…`, APIs answer 401. The real check is in `readSession()` on every route, as `authorize()` already does.

## API

| Route | Body | Answers |
| --- | --- | --- |
| `POST /api/login/check` | `{ domainId }` | 200 `{ ok: true, domainId, initials }` if the Domain ID would get in (active associate with a credential, and rules 1 to 3 match); 404 `{ error }` with the "could not find" text otherwise; 429 when rate-limited; 503 when CGSAuth is unset or unreachable. Never reveals which of the two reasons applies. |
| `POST /api/login` | `{ domainId, password, next? }` | 200 `{ ok, next }` and the cookie; 401 "Incorrect password. After 10 failed attempts your account locks for 15 minutes."; 423 "Too many wrong passwords. Try again in N minute(s)."; 403 for a temporary password; 404 as above if the person no longer gets in; 429; 503. `next` goes through `safeNext` (kept from `gate.ts`). |
| `POST /api/logout` | none | 200, cookie cleared |

Rate limits (in memory, like today's gate): `check` 30 per minute per IP + Domain ID and 300 per minute in total; `login` 10 per minute per IP + Domain ID (cgsone's figure). The client IP is the right-most `X-Forwarded-For` entry, as `unlock` does. Every `login` attempt is audited; a `check` miss is not (it is not a password attempt).

bcrypt is always run, against a dummy hash when there is no credential, so timing does not tell an unknown account from a wrong password (as cgsone).

## The screen

At `/` (replacing the lock screen), matching the Figma frames. Desktop: two columns. On the left a deep purple brand panel with the RTM Console mark and name, "Real-Time Monitoring & Escalation", the headline "See every queue, every agent, the moment it matters", the line "Live adherence triggers, nudges and escalations for the Operations floor." and "Operated by BITS · Business Intelligence & Transformation Solutions" with the BITS mark. On the right, the Carelon Global Solutions logo, the form, and the "Powered by" footer with "© 2026 CGSPH. All rights reserved." Mobile: the brand panel becomes a slim header bar and the form fills the screen. Logos come from `public/assets/logos` (all four exist). Colours and type come from the existing tokens in `app/globals.css`; the system font stands in for Elevance Sans (item 13).

```
Step 1 of 2                         Step 2 of 2
Sign in                             Sign in
Use the same credentials as your    Use the same credentials as your
CGS One App account.                CGS One App account.
Domain ID                    0/7    ┌──────────────────────────────┐
[ ][G][1][2][3][4][5]               │ (AG) Signing in as           │
Your Domain ID is on your CGS       │      AG12345         Change  │
badge, e.g. AG12345.                └──────────────────────────────┘
[        Continue        ]          Password
Can't sign in? Contact OPS Support. [••••••••••••            Show]
Access is limited to associates in  Caps Lock is on.
Iloilo and Manila.                  [         Sign in        ]
```

Behaviour:

- **Domain ID boxes:** seven single-character boxes, typing moves to the next box, Backspace to the previous, paste fills all, letters upper-cased, a counter `n/7`, placeholder letters `AG12345`. Continue is disabled until all seven are filled; then the hint becomes "Looks good." On an unknown ID the boxes turn red with the error text, as in the design. One hidden text input carries the value for password managers and screen readers (`autocomplete="username"`). Seven characters is the design's length; Domain IDs of other lengths are not expected for this floor.
- **Step 2:** the "Signing in as" card shows the initials (from CGSAuth's first and last name) and the Domain ID; **Change** returns to step 1 with the boxes filled. Password field with Show/Hide, `autocomplete="current-password"`, a Caps Lock warning (amber) while Caps Lock is on, Sign in disabled while empty. Wrong password: red field and the 401 text. Locked: the 423 text.
- **"Contact OPS Support"** links to `NEXT_PUBLIC_SUPPORT_URL`; while unset the sentence reads "Can't sign in? Contact OPS Support." without a link. (Builder's call: the design gives no target.)
- **Footer text** "Access is limited to associates in Iloilo and Manila." is shown as designed, though location is not checked (decision 5).
- After sign-in: go to `next`, else the first tab the role has (`PERMS[role].tabs[0]`).
- Signed-in header: the person's name and a **Sign out** button, in the existing header where "View as" sits.

## Other changes

- `lib/env.ts`: add `MONGODB_URI_CGSAUTH` (secret, optional; while unset sign-in answers 503 and nobody gets in, like the wall), `RTM_ADMIN_IDS`, `RTM_SENIOR_IDS`, `NEXT_PUBLIC_SUPPORT_URL`; remove `RTM_SITE_PASSWORD`. Update `.env.example`.
- **Audit (item 23, builder's call):** add a nullable `actor_domain_id` column to `audit_event`, always the signed-in person's Domain ID. `actor_id` (a Genesys uid, with its planned foreign key to `person`) and `actor_role` keep their meaning: the person and role the action was taken *as*. So an Admin viewing as a Team Lead writes `actor_role = 'tl'`, `actor_id` = that TL's uid and `actor_domain_id` = the Admin's Domain ID. `rule_version.changed_by` and `status_mapping.updated_by` are unchanged. Old rows keep a null `actor_domain_id`; no backfill. Store methods take an actor of `{ view, domainId }` in place of today's `View`.
- **Push (`lib/server/push.ts`, `TODO(SSO)`, builder's call):** `push_subscription` gets a `domain_id` column, and the view used to scope alerts is worked out at send time with the same role rules as a request. That covers Admins and Senior Leaders, whose `who` is null. Sign-out and an ended session delete that browser's subscription, so a shared floor PC does not keep the previous person's alerts. The migration deletes existing rows, which were bound to "View as" people; browsers subscribe again after signing in.
- Docs: README (env table, "Password wall" section becomes "Sign-in", API table), backlog (item 2 done with what is left, item 23, `RTM_SITE_PASSWORD` gone), backend guide's env and known gaps, then rebuild its PDF.
- Dependencies: `mongodb` and `bcryptjs` (pinned versions, checked with `npm audit`).

## Constraints

- The CGSPH server must reach the CGSAuth Atlas cluster (network egress and the Atlas IP access list). Check before deploying.
- The local `.env.local` URI is cgsone's local-dev one; production needs whichever CGSAuth cgsone's `.env.production` uses.
- The repository is public: no real Domain IDs, names or connection strings in code, tests or docs. Examples use `AG12345`. `docs/inactive-queue-members.csv` (real data, untracked) must not be committed.
- Next 16: read `node_modules/next/dist/docs/` before touching `proxy.ts`, cookies or route handlers.

## Testing

- Unit (Vitest): Domain ID normalisation; role rules 1 to 4 against a test floor; lockout counting and expiry; constant-time path (bcrypt runs with no credential); session re-check rules; `safeNext`. CGSAuth sits behind a small interface (`findAssociate`, `findCredential`, throttle and audit calls) so tests use a fake, not a real Mongo.
- Integration (PostgreSQL, existing harness): `app_session` create, read, expire, delete.
- Browser: both flows and both errors on desktop and mobile widths, Show/Hide, Caps Lock, paste into the boxes, sign-out, an agent landing on My View and a Team Lead on Console.

## Left to the builder

- File layout under `lib/server/auth/` and component split for the sign-in page.
- Exact Tailwind classes and spacing to match the frames.
- How the 5-minute re-check is scheduled (on request, cached per session).
- Mongo client options (small pool, connect and server-selection timeouts of a few seconds so a down CGSAuth answers 503 quickly).
