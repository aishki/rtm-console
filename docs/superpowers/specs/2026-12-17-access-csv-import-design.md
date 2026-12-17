# Access CSV import · Design

Date: 17 December 2026. Branch `feat/access-csv-import`. Approved in conversation the same day.

## Intent

Access is added one person at a time on the Access screen. Let the people who may do that add many at once from a CSV file, under the same rules.

## Rules (decided with the user)

- `.csv` only, with exactly two headers: `domain id` and `role` (either order; capitals and stray spaces ignored).
- Domain ID: two letters and five digits (`/^[A-Za-z]{2}\d{5}$/`), saved in upper case.
- Role: Agent, Team Lead, Manager, Senior Leader or Admin.
- **Skip, never move:** someone who already holds any role is left unchanged and reported. A file cannot promote, demote or remove anyone.

## Builder's calls

- Invalid rows do not block valid ones: the preview lists them with line number and reason, and only valid rows are imported.
- The same ID twice with one role: the first counts, the rest are skipped. With different roles: every one of its rows is rejected.
- At most 2,000 people and 256 KB per file.
- The file itself is sent (`POST /api/access/import`), and the server runs the same parser, so the preview is never trusted.
- Same gate as Add person: `rtmdevs`, and `RTM_ACCESS_LOCKED` / `RTM_ACCESS_MANAGERS`.
- Each person must be an active CGSAuth associate. If CGSAuth fails part way through the lookups, nothing is changed.
- Writes are per role, not per person: the log rows first (one per person), then one update of the group. If one role's write fails, the others still go ahead and each row says what happened to it.
- Who already holds a role is read fresh, inside the same one-at-a-time queue as other access changes.

## Approaches

| | Approach | Trade-off | Outcome |
| --- | --- | --- | --- |
| A | One request, batch write per role | New route and a batch write | **Chosen** |
| B | The browser calls Add person once per row | No server change, but every call re-reads every list and name, and closing the tab leaves it half done | Rejected |
