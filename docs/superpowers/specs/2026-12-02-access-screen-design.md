# Access screen · Design

Date: 2 December 2026. Leftover (b) of backlog item 2. Branch `feat/access-screen`, stacked on `feat/floor-per-person` (PR #66).

## Intent

Today Admins and Senior Leaders are the Domain IDs in `RTM_ADMIN_IDS` / `RTM_SENIOR_IDS`: changing them means editing server settings and restarting, with no record of who changed what. Move both lists into cgsone's `CustomGroup` collection (the way cgsone's own apps keep their admin groups), and let RTM Admins manage them on an Access screen in RTM, with every change recorded in cgsone's role-grant log. Managers and Team Leads stay derived from Genesys (decided with the user, 2 December 2026).

## Goals

- Admins add and remove Admins and Senior Leaders on RTM's own **Access** screen; a change applies on that person's next request, with no restart and no sign-out.
- Every change is recorded (who, whom, which role, when) before it is applied, in cgsone's role-grant log, exactly as cgsone's CIAP admin access does.
- The screen shows the history of changes.

## Non-goals

- Managers, Team Leads and agents (still from Genesys reporting lines).
- Managing any other cgsone group, or editing groups from cgsone's own screens (cgsone may read the same groups; nothing there changes).
- Linking Managers to Towers (backlog items 22 and 25).

## Anti-goals

- Never lock out every Admin.
- A CGSONE outage must not take away anyone's access mid-shift.
- Never write to any CGSONE collection other than the two groups' documents and the role-grant log.

## Decisions (with the user, 2 December 2026)

1. **Storage: cgsone `CustomGroup`** in the CGSONE database, not a new RTM table and not the env vars.
2. **Managed on RTM's own Access screen** (not in cgsone), RTM writing to cgsone like CIAP's admin route.

## Approaches

| | Approach | Trade-off | Outcome |
| --- | --- | --- | --- |
| A | RTM's Access screen writes to cgsone `CustomGroup` + role-grant log | RTM Admins manage access where they work; cross-app writes, following cgsone's own pattern | **Chosen** |
| B | An RTM section in cgsone's admin pages; RTM only reads | No cross-app writes; the change lands in the cgsone repo, and RTM Admins go to cgsone | Rejected |
| C | A table in RTM's PostgreSQL | Self-contained, but not where the user wants access kept | Rejected (superseded by decision 1) |

## Design

### Where the lists live (CGSONE)

- Connection: new setting `MONGODB_URI_CGSONE` (same validation as `MONGODB_URI_CGSAUTH`: scheme, database named, TLS policy outside development and test). While unset, the Access screen says access is managed in server settings and is read-only, and roles come from the fallback below.
- Groups (`customgroups` collection, `{ name, members: string[] }`): **`rtmadmins`** and **`rtmseniors`**. Members are normalised Domain IDs.
- Role-grant log (`rolegrantlogs` collection), one row per change, the same fields cgsone writes: `{ app: "RTM", action: "grant" | "revoke", role: "rtmadmins" | "rtmseniors", targetDomainId, approvedBy, approvedAt, previousRole: null }`.
- Collection names follow Mongoose's pluralisation in cgsone (`CustomGroup` → `customgroups`, `RoleGrantLog` → `rolegrantlogs`); confirm read-only against the database before relying on them, as with CGSAuth.
- Writes, in this order (as `app/api/ciap/admin/access/route.js` does): check the target is an active CGSAuth associate (`associates`, `active: true`, `disabled: { $ne: true }`); **insert the role-grant row first**; only if that succeeded, `$addToSet` (grant, upsert the group) or `$pull` (revoke). A failed log write refuses the change: "We could not record this access change, so it was not applied. Please try again."

### Who counts

- `accessLists()` (lib/server/auth/lists.ts) returns the members of `rtmadmins` / `rtmseniors` from an **in-memory copy shared by every server bundle** (on `globalThis`), refreshed from CGSONE every **60 s** and immediately after each change made on the screen. A failed refresh keeps the last good copy (logged); the copy survives until the next successful read.
- **Emergency fallback:** `RTM_ADMIN_IDS` stays as an optional, normally empty setting. Its IDs always count as Admins, show on the screen as "From server settings" and can't be removed there. `RTM_SENIOR_IDS` is removed. Before the first successful CGSONE read after a start (or while `MONGODB_URI_CGSONE` is unset), only the fallback Admins count.
- Roles keep being worked out on every request (the floor-per-person rules), so a change applies on the person's next request.

### Guards

- Only a signed-in person whose **real** role is Admin (not "View as") may read or change the lists.
- Removing the last Admin is refused unless at least one fallback Admin is set: "There must always be at least one Admin."
- An Admin can remove themselves only if another Admin remains (same rule).
- A Domain ID in both groups is allowed (Admin wins, as today).

### API

| Route | Body | Answers |
| --- | --- | --- |
| `GET /api/access` | none | `{ admins, seniors, history, managedIn: "cgsone" \| "settings" }`; each person `{ domainId, name, source: "cgsone" \| "settings" }` (names from CGSAuth, `null` when not found); `history`: the last 100 role-grant rows for `app: "RTM"`, newest first, with names |
| `POST /api/access` | `{ domainId, role: "admin" \| "senior" }` | the updated lists; 400 invalid ID or role; 404 "Associate not found"; 409 already in the group; 500 log write failed (change not applied); 503 CGSONE unreachable |
| `DELETE /api/access` | `{ domainId, role }` | the updated lists; 403 for a fallback Admin; 409 last Admin; 404 not in the group; 500 / 503 as above |

### The screen

A new **Access** tab, visible to Admins only (`PERMS.admin.tabs` gains `"access"`):

```
Access                                     Managed in CGS One  [ Add person ]
Admins
  Ada Santos   AG12345   From server settings
  Ben Cruz     AG23456                                         [ Remove ]
Senior Leaders
  Cy Lim       AG34567                                         [ Remove ]
History
  2 Dec 2026 14:05  Ben Cruz granted Senior Leader to Cy Lim
```

Add: Domain ID (normalised as at sign-in) and a role; the name appears after a successful add. Remove asks for confirmation in the page (no browser dialog). Errors are shown inline with the texts above.

### Migration of today's settings

No seed script. On the first deploy the current `RTM_ADMIN_IDS` people are fallback Admins; one of them adds every Admin and Senior Leader on the Access screen (each add is logged in cgsone). Then `RTM_SENIOR_IDS` is removed and `RTM_ADMIN_IDS` is cut down to the emergency fallback (normally one or two IDs).

### Builder's calls (2 December 2026)

- **Loading:** the server keeps one process (backlog item 16), so the shared in-memory copy is the source for every request. At start-up, after `boot()`, the server waits for the first CGSONE read for up to **5 s** before starting org floors, then refreshes every 60 s on a timer (unref'd). `accessLists()` stays synchronous. Nothing role-related is saved in a session (roles are worked out per request), so the few seconds before the first read only affect requests made in them.
- **Guards read fresh:** before a remove, the server re-reads the group from CGSONE and checks the last-Admin rule against that, not the cache.
- **A missing group document means no members** (it is created by the first grant, with an upsert); a failed read is an error and keeps the last good copy.
- **Writes match cgsone's Mongoose documents:** set `updatedAt` on every change and `createdAt` with `$setOnInsert`; retry once on a duplicate-key error from a racing upsert.
- **Member spellings:** members are normalised (trimmed, upper-cased) when read; a remove `$pull`s every case spelling of the ID, as CIAP does.
- **Status codes** stay as in the API table (403 fallback Admin, 409 duplicate / last Admin). An Admin may remove themselves while another Admin remains, and fallback Admins count as "another Admin" — this deliberately differs from CIAP, which refuses self-removal.
- **CGSONE not set** (`managedIn: "settings"`): the Access tab is shown read-only with the fallback Admins; `POST` / `DELETE` answer 503 "Access is managed in server settings until CGS One is connected."
- **Names:** a person with no active CGSAuth account (for example someone who has left) is shown by Domain ID only.

## Constraints

- Public repository: no real Domain IDs, names or URIs.
- `MONGODB_URI_CGSONE` needs working credentials (the CGSAuth URI copied earlier was rejected by Atlas).
- RTM writes only the two group documents and role-grant rows in CGSONE.

## Testing

- Unit, with a fake CGSONE (as `fakeCgsAuth`): log-then-apply order (log failure → no membership change); grant to a non-associate → 404; duplicate → 409; last-Admin guard with and without fallback; fallback Admins can't be removed; refresh keeps the last good copy on failure; refresh after a change; Domain IDs normalised.
- Routes: Admin-only on the real role; View-as Admins are refused.
- Browser: the Access tab for an Admin (add, remove, history), hidden for others.

## Left to the builder

File layout (e.g. `lib/server/auth/cgsone.ts` beside `cgsauth.ts`), the history page size if 100 is awkward, the screen's styling within the existing components.
