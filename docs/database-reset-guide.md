# Data Retention, Backups and Clearing the Database — RTM Console

**Keeping one week of floor activity, backing up every night, and clearing the database when that is not enough**

| | |
|---|---|
| Organization | Carelon Global Solutions PH |
| Prepared by | Arielle Jimera |
| Date | 2026-12-09 |
| Status | v1.2 — Set-up steps as run on CGSPH on 9 Dec 2026; restore on CGSPH (app-ctl, pg_restore 19, keeping a dump) |
| Classification | Internal — Confidential |

---

## 1. Purpose and scope

The RTM Console database (`rtm_console`) keeps one week of floor activity. Every night a job backs up the whole database, then deletes activity older than 7 days. Older history lives only in the backups, which are kept for 30 days.

This guide covers that nightly job, and the full clears (Levels 1 to 3) for the rare times you must empty more. It is for backend developers on the BITS RTM Dev Team and anyone who deploys to CGSPH.

- **Retention (the routine):** `tools/db/rtm_retention.sh` runs `pg_dump`, checks the dump, then runs `tools/db/rtm_retention.sql`. It was tested on 9 December 2026 against a local test database with seeded call-outs on both sides of the cutoff. It has not run on CGSPH yet.
- **Full clears (the exception):** `tools/db/rtm_clear_data.sql` (Levels 1 and 2) and `tools/db/rtm_full_reset.sql` (Level 3). All three levels were tested on 8 December 2026 against a test database built from the 11 migrations in `lib/db/migrations/` (reference through session_floor). The server, pgAdmin and restore steps follow the Backend Guide but have not been run on CGSPH yet.

Production goes forward only, as the Backend Guide says. Retention and clearing are not migrations: they change rows, never the schema. Only Level 3 drops tables, and it rebuilds them with `npm run db:migrate`.

## 2. Choose what to run

The nightly retention job is the normal way the database stays small. Run a full clear only when retention is not enough, and pick the smallest level that does the job.

| Level | Command | Clears | Keeps | Needs db:migrate after |
| --- | --- | --- | --- | --- |
| Retention · nightly | `tools/db/rtm_retention.sh` (cron) | Activity older than 7 days, after a backup | The last 7 days and today, and everything Level 1 keeps | No |
| 1 · Activity | `psql ... -v level=1 -f tools/db/rtm_clear_data.sql` | Call-outs, incidents, shifts, strikes, raw events, alert log, push subscriptions, sign-in sessions, audit trail | People, queues, queue map, Tower/Sub-Tower/LOB, rule overrides, rules and their edits, routes, orgs, status mapping | No |
| 2 · Activity + floor setup | `psql ... -v level=2 -f tools/db/rtm_clear_data.sql` | Everything in Level 1, plus people, queues, queue membership, queue map, Tower/Sub-Tower/LOB, rule overrides | Regions, orgs, routes, the 14 rules with any admin edits, status mapping, migration history | No |
| 3 · Full reset | `psql ... -f tools/db/rtm_full_reset.sql` | All 25 tables and the migration history | The database, the rtm_app and rtm_migrator logins, their passwords and grants | Yes |
| Local only | `docker compose down -v` | The whole local container volume | Nothing | Yes, after `npm run db:up` |

When to use each:

- **Retention:** always, every night. Nothing to decide.
- **Level 1:** before go-live, or after testing on the server left test call-outs inside the last week, when the people and queue map are right.
- **Level 2:** the queue map or people are wrong, for example after uploading the wrong WFM mapping workbook. The floor and the next upload refill them.
- **Level 3:** the rules themselves must go back to their defaults, or the schema is in a bad state. Admin rule edits are lost.
- **Local only:** your own PC. Never on the server.

## 3. Nightly backup and 7-day retention

Each night `rtm_retention.sh` does three things, in order, and stops at the first failure:

1. **Back up.** `pg_dump` writes the whole database to `~/rtm_backups/rtm_console_<date>_<time>.dump`, and `pg_restore --list` checks the file can be read. If either fails, nothing is deleted.
2. **Delete activity older than 7 days.** `rtm_retention.sql` runs in one transaction: if any statement fails, nothing is deleted.
3. **Delete old backups.** Dumps older than 30 days are removed. The newest dump is never removed.

The app can keep running. An acknowledgement, comment, incident change or alert for a call-out or incident that is gone changes nothing and fails nothing. Old open call-outs and incidents stay on screen until the app's next restart, which no longer loads them.

### 3.1 What retention deletes and keeps

The cutoff is the Eastern midnight 7 days before today. On 9 December it deletes days up to and including 1 December, and keeps 2 December onwards.

| Table | Deleted when | Always kept, whatever its age |
| --- | --- | --- |
| monitoring_instance | Call-out on a day before the cutoff, open or acknowledged | The newest call-out (the app numbers new call-outs from it) |
| incident_log | Incident on a day before the cutoff, or whose call-out is deleted, whatever its status | — |
| notification_log | Sent before the cutoff, or its call-out is deleted | — |
| agent_rule_state | Strikes on a day before the cutoff | — |
| shift | Closed day before the cutoff with nothing left in it | The active day; the day of the newest call-out |
| source_event_stream | Event before the cutoff (normally already emptied at midnight) | — |
| audit_event | Written before the cutoff | — |
| app_session | Expired before the cutoff | Live sessions and recently expired ones: nobody is signed out |
| All other tables | Never | People, queues, queue map, Tower/Sub-Tower/LOB, rules, rule overrides, routes, orgs, status mapping, push subscriptions, `incident_counter` |

Call-out and incident numbers carry on. They never restart or repeat, because the newest call-out and `incident_counter` are kept. To restart incident numbers on purpose, see §3.6.

> **What people notice**
> The console's history, exports and incident reports only reach back 7 days. Anything older has to come from a backup (§3.5).

### 3.2 Set it up on CGSPH (once)

These are the steps used for the first run on CGSPH on 9 December 2026. Run them in the app's folder (`/dex/superapp/rtm-console`), as your own login. Nothing here needs the app stopped.

1. **Get the scripts.** The server has local changes, so put them aside while you pull.

```bash
cd <app-folder>
git stash && git pull && git stash pop
ls tools/db/rtm_retention.sh tools/db/rtm_retention.sql tools/db/rtm_reset_incidents.sql
```

2. **Build the connection from `.env.local`.** This reads the values without printing them, and stores the rtm_migrator password in `~/.pgpass` (mode 600). The password never goes on a command line, in shell history or in the crontab.

```bash
v() { grep -E "^$1=" .env.local | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }
touch ~/.pgpass && chmod 600 ~/.pgpass
printf '%s:%s:%s:%s:%s\n' "$(v DB_HOST)" "$(v DB_PORT)" "$(v DB_NAME)" "$(v DB_MIGRATE_USER)" "$(v DB_MIGRATE_PASSWORD)" >> ~/.pgpass
export RTM_DB="host=$(v DB_HOST) port=$(v DB_PORT) dbname=$(v DB_NAME) user=$(v DB_MIGRATE_USER) sslmode=verify-full sslrootcert=$(realpath "$(v DB_CA_CERT)")"
```

Add the `.pgpass` line once only. In a new shell, run just the `v()` and `export RTM_DB` lines again.

3. **Check the connection and the tools.**

```bash
psql "$RTM_DB" -X -c "SELECT current_user, current_database();"   # rtm_migrator | rtm_console
pg_dump --version                                                  # 17 or newer (CGSPH has 19)
```

A dump can only be restored with `pg_restore` of the same version or newer, so CGSPH's dumps are restored on CGSPH (§10).

4. **Make the backup folder and check the space.** Only you can read it: the dumps hold Domain IDs and names. Allow room for about 30 dumps (the first was 39 MB).

```bash
mkdir -p -m 700 ~/rtm_backups
df -h ~
```

5. **See what the first run will delete.**

```sql
SELECT count(*)                                      AS days,
       min(shift_date)                               AS oldest_day,
       (SELECT count(*) FROM monitoring_instance)    AS callouts,
       (SELECT count(*) FROM monitoring_instance WHERE status = 'open')    AS open_callouts,
       (SELECT count(*) FROM incident_log)           AS incidents
FROM shift;
```

6. **Run it once by hand** and keep the output in the log.

```bash
bash tools/db/rtm_retention.sh 2>&1 | tee -a ~/rtm_backups/retention.log
```

Expect, in order: the backup line with its size, two rows of `..._deleted` counts, `0 | 0` old call-outs and incidents kept with the oldest day 7 days back, "regions 2, orgs 3, routes 5, rules 14", and `done`. The first run is the largest: on 9 December 2026 it deleted 293,590 call-outs, 155,836 incidents and 46 days in about 30 seconds.

7. **Optional: restart incident numbers** with §3.6, then schedule the job (§3.3). On 9 December 2026 the reset ran straight after the first retention run, with the app stopped for it: every incident deleted, the counter emptied, and the next incident is INC-2026-0001.

### 3.3 Schedule it

Add one line to the app user's crontab (`crontab -e`). The example runs at 03:30 Eastern, after the floor's midnight.

```bash
CRON_TZ=America/New_York
30 3 * * * cd <app-folder> && RTM_DB="host=<DB_HOST> port=5432 dbname=rtm_console user=rtm_migrator sslmode=verify-full sslrootcert=<DB_CA_CERT>" bash tools/db/rtm_retention.sh >> $HOME/rtm_backups/retention.log 2>&1
```

- CGSPH is Ubuntu: the service is `cron` (`systemctl status cron`). If `crontab` is missing, ask someone with sudo to install the `cron` package.
- Cron does not read your shell's `RTM_DB`: write the real host and certificate path in the line. The password still comes from `~/.pgpass`.
- If the server's cron ignores `CRON_TZ`, it uses the server clock: convert 03:30 Eastern to that time.
- To keep a different number of days, add `KEEP_DAYS=14` (database) or `BACKUP_DAYS=60` (dumps) before `bash`.

### 3.4 Check it ran

```bash
tail -40 ~/rtm_backups/retention.log    # ends with "done"
ls -lh ~/rtm_backups/*.dump | tail -3   # one dump per night
```

```sql
SELECT min(shift_date) AS oldest_day FROM shift;   -- about 7 days ago
```

A night without "done" in the log means nothing was deleted that night, or the backup failed. See §11.

### 3.5 Getting older data back

To look something up from before the cutoff, restore a dump into a separate, temporary database. Never restore it over `rtm_console` for this: that would undo everything since the dump.

```bash
ADMIN="host=<DB_HOST> port=5432 user=<master login> sslmode=verify-full sslrootcert=<DB_CA_CERT>"
psql "$ADMIN dbname=postgres" -c "CREATE DATABASE rtm_console_restore"   # needs a login that can create databases
pg_restore --no-owner -d "$ADMIN dbname=rtm_console_restore" ~/rtm_backups/rtm_console_<date>_<time>.dump
# query it, then:
psql "$ADMIN dbname=postgres" -c "DROP DATABASE rtm_console_restore"
```

Drop it as soon as you have what you need: it holds Domain IDs and names.

### 3.6 Deleting every incident and restarting their numbers

Retention keeps incidents from the last 7 days and never restarts the numbers. To delete every incident, finished or not, and start again at INC-<year>-0001, run `tools/db/rtm_reset_incidents.sql` once. Call-outs, strikes and alerts stay.

The app must be stopped: the running engine holds the incidents and the counter in memory and would write the old number back. The script refuses to run while the app is connected.

```bash
bash tools/db/rtm_retention.sh                 # takes the backup first
sudo -n -u ubuntu app-ctl stop <app-name>
psql "$RTM_DB" -X -f tools/db/rtm_reset_incidents.sql
sudo -n -u ubuntu app-ctl start <app-name>
```

Expect "0 incidents" and "0 counter_rows" at the end.

## 4. Table-by-table reference

The database has 25 app tables plus Kysely's two migration tables. This table says what the nightly job and each level clear, and what fills each table again.

| Table | Holds | Filled by | Retention (7 days) | Cleared at level |
| --- | --- | --- | --- | --- |
| source_event_stream | Today's raw feed events (agent state, call ends, queue numbers) | Genesys feed | Older rows | 1 |
| notification_log | One row per desktop alert per browser (monthly partitions) | Engine | Older rows | 1 |
| incident_log | Incidents (strike 3 and later), owner, notes | Engine | Older rows | 1 |
| incident_counter | Last incident number per year | Engine | Kept | 1 |
| monitoring_instance | Call-outs; `instance_id` is the number on screen | Engine | Older rows | 1 |
| agent_rule_state | Strikes per agent, rule and shift | Engine | Older rows | 1 |
| shift | One US Eastern day per org | Engine | Older, once empty | 1 |
| push_subscription | Desktop-alert subscriptions per browser | Users | Kept | 1 |
| app_session | Sign-in sessions | Sign-in | Expired, older | 1 |
| audit_event | Who changed what (rules, incidents, acks) | App | Older rows | 1 |
| rule_override | Rule settings per Tower, Sub-Tower or LOB | Admins on the Rules tab | Kept | 2 |
| queue_member | Which queues each agent is on | Genesys feed | Kept | 2 |
| queue_lob_map | The WFM mapping upload, queue to LOB | Mapping upload | Kept | 2 |
| queue | Genesys queues | Genesys feed | Kept | 2 |
| person | Agents and supervisors, keyed by Genesys user ID | Genesys feed + CGS directory | Kept | 2 |
| lob | LOBs | Mapping upload | Kept | 2 |
| sub_tower | Sub-Towers | Mapping upload | Kept | 2 |
| tower | Towers | Mapping upload | Kept | 2 |
| rule_version | Every version of each rule, incl. admin edits | Migrations + admins | Kept | 3 |
| rules_master | The 14 rules and their current version | Migrations | Kept | 3 |
| status_mapping | Genesys status to console state | Migrations | Kept | 3 |
| notification_route_step | Who each strike reaches, per route | Migrations | Kept | 3 |
| notification_route | The 5 alert routes | Migrations | Kept | 3 |
| genesys_org | The 3 Genesys orgs, `on_screen` flag | Migrations | Kept | 3 |
| genesys_region | Genesys regions | Migrations | Kept | 3 |
| kysely_migration, kysely_migration_lock | Which migrations have run | `db:migrate` | Kept | 3 |

At Level 2, `rule_version.changed_by` and `status_mapping.updated_by` are set to NULL, because the people they point at are deleted. The rule edits stay; only the link to who made them goes.

## 5. Before you start a full clear

You need shell access to CGSPH, the migrator login, and the team's go-ahead. Clearing production data cannot be undone without the backup in step 3.

### 5.1 What you need

| Item | Where it is |
| --- | --- |
| Shell on CGSPH, in the app's folder | Private deployment note (kept outside the repo) |
| App name, for `app-ctl` | Private deployment note |
| `DB_HOST`, `DB_PORT`, `DB_NAME` (rtm_console) | `.env.local` in the app's folder |
| Migrator login: `DB_MIGRATE_USER` (rtm_migrator), `DB_MIGRATE_PASSWORD` | `.env.local`, and the team password manager |
| RDS certificate bundle path | `DB_CA_CERT` in `.env.local` (the file Van Reservation uses) |
| `psql`, `pg_dump` and `pg_restore`, version 17 or newer (CGSPH has 19) | Ask someone with sudo to install the PostgreSQL client if missing |

**Why rtm_migrator, not rtm_app.** Emptying a table with TRUNCATE needs the table's owner. `rtm_migrator` owns every RTM table. `rtm_app` can only read and write rows, and may TRUNCATE only `source_event_stream`. The master login (vanadmin) is not the owner on RDS: it must run `SET ROLE rtm_migrator;` first. The nightly job also runs as rtm_migrator, so `pg_dump` can read every table.

### 5.2 Safety rules

- Tell the floor leads first. Clearing removes the day's call-outs and incidents from every screen.
- Do it outside floor hours. The app must be stopped while the script runs (step 2 says why).
- Always take a backup first, even for Level 1. The nightly dump is not enough: it misses everything since 03:30.
- Check the server name and database before running anything. The scripts refuse to run unless the database is `rtm_console` or `rtm_console_test`.
- Never touch the Van Reservation database on the same instance. Nothing here needs it.
- Never run `TRUNCATE ... CASCADE` by hand on these tables. See §11.

## 6. Full clear on the server (CGSPH)

The whole job takes about 10 minutes, most of it the backup. Run every command in the app's folder on CGSPH. Replace `<app-name>`, `<DB_HOST>` and `<DB_CA_CERT>` with the values from the deployment note and `.env.local`.

1. **Set up the connection string.** Copy the values from `.env.local`. psql reads the password from `~/.pgpass` or asks for it, so it never lands in your shell history.

```bash
export RTM_DB="host=<DB_HOST> port=5432 dbname=rtm_console user=rtm_migrator sslmode=verify-full sslrootcert=<DB_CA_CERT>"
psql "$RTM_DB" -c "SELECT current_user, current_database();"
```

Expect `rtm_migrator | rtm_console`. If it fails, fix the login before going on.

2. **Stop the app.** The engine keeps today's floor in memory and writes it to the database about once a second. If it keeps running, it writes rows back while you clear, or right after.

```bash
sudo -n -u ubuntu app-ctl stop <app-name>
sudo -n -u ubuntu app-ctl status     # <app-name> must show "stopped"
```

3. **Back up the database.** Use the same folder as the nightly dumps, so they are kept for 30 days too.

```bash
pg_dump "$RTM_DB" -Fc -f ~/rtm_backups/rtm_console_$(date +%F_%H%M).dump
pg_restore --list ~/rtm_backups/rtm_console_$(date +%F)_*.dump | head -20   # check it is readable
```

4. **Get the scripts onto the server.** Run `git pull` so the files in `tools/db/` are current.

5. **Run the level you chose.** The script prints row counts before and after, and runs in one transaction. If any statement fails, nothing is cleared.

```bash
# Level 1: activity only
psql "$RTM_DB" -v level=1 -f tools/db/rtm_clear_data.sql

# Level 2: activity + people, queues, queue map, groupings, overrides
psql "$RTM_DB" -v level=2 -f tools/db/rtm_clear_data.sql

# Level 3: drop everything, then rebuild
psql "$RTM_DB" -f tools/db/rtm_full_reset.sql
npm run db:migrate
npm run db:status   # all migrations must show as applied
```

Check the last block of output: regions 2, orgs 3, routes 5, rules 14.

6. **Levels 2 and 3: decide about the old queue map file.** On start, the app copies `.rtm/queue-map.json` into the database if `queue_lob_map` is empty. To keep the map empty until the next upload, move the file aside:

```bash
mv .rtm/queue-map.json .rtm/queue-map.json.bak
```

7. **Start the app and watch the logs.**

```bash
sudo -n -u ubuntu app-ctl start <app-name>
sudo -n -u ubuntu app-ctl status     # online; run it again after 30 s, the restart count must not climb
```

A bad setting or a database error shows as one message at start-up.

8. **Check the result** with the queries in §9.1. Then tell the floor leads it is done.

## 7. Running a full clear from pgAdmin instead of psql

pgAdmin works, but it cannot run the scripts as files. The lines that start with `\` (`\if`, `\gset`, `\echo`) are psql commands, and pgAdmin rejects them. Paste only the SQL between `BEGIN;` and `COMMIT;`.

Stop the app and take the backup first (§6, steps 2 and 3); pgAdmin's Backup dialog also works, in Custom format.

1. In the Object Explorer, expand **van-reservation-prod**, then **Databases**, right-click **rtm_console** and open a **Query Tool**. Check the title bar names that server and that database.

2. Switch to the owner. The master login cannot empty RTM tables on its own.

```sql
SET ROLE rtm_migrator;
SELECT current_user, current_database();   -- rtm_migrator | rtm_console
```

3. Paste the block for your level, highlight all of it, and press F5.

- **Level 1:** the `BEGIN;`, the `TRUNCATE TABLE ... RESTART IDENTITY;` and the `COMMIT;`. Leave out the block between `\if :do_level2` and `\endif`.
- **Level 2:** the same, plus the statements inside `\if :do_level2 ... \endif`, without those two lines. Keep them before `COMMIT;`.
- **Level 3:** the `BEGIN; DROP TABLE IF EXISTS ... CASCADE; COMMIT;` block from `rtm_full_reset.sql`. Then run `npm run db:migrate` on the server.

4. Run `RESET ROLE;` and close the tab. If a statement failed partway, close the tab without saving so the session does not stay as rtm_migrator.

5. Start the app and check the result, as in §6, steps 7 and 8.

Retention is not meant for pgAdmin: it uses psql variables for the cutoff, and its backup comes from the shell script.

## 8. Step by step on a developer PC (local Docker)

On your own PC the fastest reset is to delete the Docker volume and migrate again. It takes under a minute and needs no backup unless you want your local data. The local container is PostgreSQL 17.7 on port 5435, user `rtm_local`, password `rtm_local_only` (see `docker-compose.yml`). No nightly job runs locally.

### 8.1 Full local reset

1. Stop the dev server (`Ctrl+C` on `npm run dev`).

2. Delete the container and its data volume. `-v` removes only this project's volume, `rtm-console_rtm-console-pgdata`.

```bash
docker compose down -v
```

3. Start a fresh container. The init script in `tools/db/init/` creates `rtm_console_test` again for the integration tests.

```bash
npm run db:up
```

4. Build the tables and reference data.

```bash
npm run db:migrate
npm run db:status
```

5. Start the app with `npm run dev`. Upload the WFM mapping workbook again on the Console if you need the queue map.

### 8.2 Keep the container, clear only data

Use the same scripts as the server. The local login is a superuser, so no `SET ROLE` is needed.

```bash
psql "postgres://rtm_local:rtm_local_only@localhost:5435/rtm_console" -v level=1 -f tools/db/rtm_clear_data.sql
psql "postgres://rtm_local:rtm_local_only@localhost:5435/rtm_console" -v keep_days=7 -f tools/db/rtm_retention.sql
```

To clear the integration-test database, point the same command at `rtm_console_test`.

### 8.3 Undo only the last migration

`npm run db:rollback` undoes one migration at a time. It runs only when `APP_ENV` is `development` or `test`, and is refused on staging and production.

## 9. After a full clear

The app starts on an empty floor, and everyone must sign in again. These are the visible effects:

| Effect | Level | What to tell people |
| --- | --- | --- |
| Everyone is signed out | All | Sign in again with Domain ID and password |
| Desktop alerts stop | All | Turn desktop alerts on again in each browser |
| Call-out numbers restart at 1 | All | Old exports may reuse the same numbers |
| Incident numbers restart at INC-2026-0001 | All | Same: keep old reports apart |
| Strikes are back to zero | All | Today's escalations start over |
| Audit history is gone | All | Keep the backup if anyone may ask who changed what |
| People and queues reappear | 2, 3 | Within a minute, from the Genesys feed |
| Queue map and Tower/Sub-Tower/LOB are empty | 2, 3 | Upload the WFM mapping workbook again (or keep `.rtm/queue-map.json`) |
| Rule overrides are gone | 2, 3 | Admins re-enter them on the Rules tab |
| Rules back to defaults | 3 | Admins re-apply any rule edits |

> **Retention is different**
> The nightly retention job has none of these effects: numbers carry on and nobody is signed out.

### 9.1 Check the result

Run this as rtm_migrator (or rtm_app) a minute after the app starts:

```sql
SELECT
  (SELECT count(*) FROM monitoring_instance) AS callouts,    -- 0 right after; grows on a live floor
  (SELECT count(*) FROM incident_log)        AS incidents,   -- 0
  (SELECT count(*) FROM audit_event)         AS audit_rows,  -- 0 or a few from start-up
  (SELECT count(*) FROM person)              AS people,      -- refills from Genesys
  (SELECT count(*) FROM queue_lob_map)       AS queue_map,   -- 0 after Level 2/3 until the upload
  (SELECT count(*) FROM rules_master)        AS rules,       -- 14
  (SELECT count(*) FROM notification_route)  AS routes,      -- 5
  (SELECT count(*) FROM genesys_org)         AS orgs;        -- 3
```

After Level 3, also check that `rtm_app` still has its rights:

```sql
SELECT has_table_privilege('rtm_app', 'person', 'INSERT')                 AS app_can_write,    -- true
       has_table_privilege('rtm_app', 'source_event_stream', 'TRUNCATE') AS app_can_truncate; -- true
```

Both were true in testing: the default privileges set during the pgAdmin setup cover the new tables, and the source_events migration grants TRUNCATE again.

## 10. Restoring from a backup

A dump puts the database back exactly as it was when the dump was taken, at any level. It also undoes everything after it, so restore over `rtm_console` only to recover from a bad clear or lost data. To look up old records, use §3.5 instead. Restore the whole dump; do not try to restore single tables, because the foreign keys tie them together.

1. Stop the app: `sudo -n -u ubuntu app-ctl stop <app-name>`. Make sure the nightly job is not running (`pgrep -f rtm_retention.sh` prints nothing).

2. Restore, replacing what is there now. `--single-transaction` means it either restores fully or changes nothing.

```bash
pg_restore --clean --if-exists --no-owner --single-transaction \
     -d "$RTM_DB" ~/rtm_backups/rtm_console_<date>_<time>.dump
```

3. Check the migration history matches the code: `npm run db:status`. If the code has newer migrations than the backup, run `npm run db:migrate`.

4. If you moved `.rtm/queue-map.json` aside, move it back: `mv .rtm/queue-map.json.bak .rtm/queue-map.json`.

5. Start the app (`sudo -n -u ubuntu app-ctl start <app-name>`) and run the query in §9.1.

Restore on CGSPH. A dump can only be read by `pg_restore` of the same version as the `pg_dump` that made it, or newer. CGSPH has version 19, so its dumps cannot be restored with older tools, such as version 17 on a PC.

Restoring also undoes anything done after the dump, such as an incident reset (§3.6): run that again afterwards if it is still wanted.

Dumps stay in `~/rtm_backups` on CGSPH for 30 days, then the nightly job removes them. They hold Domain IDs and names, so never copy one to a PC, a ticket or a chat. To keep one longer, copy it to a folder the job does not clean:

```bash
mkdir -p -m 700 ~/rtm_backups_keep && cp ~/rtm_backups/rtm_console_<date>_<time>.dump ~/rtm_backups_keep/
```

## 11. Pitfalls and troubleshooting

> **The worst mistake**
> It is `TRUNCATE person CASCADE`. `rule_version` and `status_mapping` point at `person`, so CASCADE also empties them, and with them `rules_master`: all 14 rules, their versions and the status mapping are gone. This happened during testing. The script avoids it by unlinking those columns and deleting `person` rows instead. If it happens anyway, restore the backup, or run Level 3 and `npm run db:migrate`.

| Symptom | Cause | Fix |
| --- | --- | --- |
| `must be owner of table ...` or `permission denied` | Connected as rtm_app, or as vanadmin without `SET ROLE` | Connect as rtm_migrator, or run `SET ROLE rtm_migrator;` first |
| `cannot truncate a table referenced in a foreign key constraint` | A hand-typed TRUNCATE that leaves out a linked table | Use the script; never add CASCADE |
| Rows are back right after a full clear | The app was still running and its write queue flushed | Stop it with `app-ctl`, clear again, then start it |
| Queue map is back after Level 2 or 3 | The app re-imported `.rtm/queue-map.json` on start | Move the file aside (§6, step 6), clear again |
| `STOP: connected to the wrong database` or `STOP: RTM_DB points at ...` | The connection points at postgres or Van Reservation | Fix `dbname=rtm_console` in `RTM_DB` (or in the crontab line) |
| `syntax error at or near "\"` | Script pasted into pgAdmin | Use psql, or paste only the SQL (§7) |
| `certificate verify failed` | Wrong `sslrootcert` path | Use the `DB_CA_CERT` path from `.env.local`. Never turn verification off |
| `too many connections for role "rtm_migrator"` | The role allows 3 connections; pgAdmin tabs hold them | Close pgAdmin tabs on rtm_console and retry. The nightly job uses 1 at a time |
| `fe_sendauth: no password supplied` in `retention.log` | Cron has no `~/.pgpass` entry, or its mode is not 600 | Fix the line in `~/.pgpass` and `chmod 600 ~/.pgpass` |
| `retention.log` has no line for last night | Cron did not run: `crond` stopped, or `CRON_TZ` ignored | `systemctl status cron`; check the crontab time against the server clock |
| `pg_dump: error: ... No space left on device` | The disk is full of dumps | Free space, or lower `BACKUP_DAYS`. Nothing was deleted from the database that night |
| An old open call-out or incident still shows on screen | The app loaded it before retention deleted it | It goes at the app's next restart. Nothing is saved for it meanwhile |
| `db:migrate` reports nothing to run after Level 3 | `kysely_migration` was not dropped | Re-run `rtm_full_reset.sql` as rtm_migrator; check its last query lists no tables |
| Level 3's last query lists no tables, but tables remain | `DB_SCHEMA` is set, so the tables are in another schema | Check `\dt <schema>.*`; the scripts expect the default `public` schema |
| Yesterday's events still in `source_event_stream` | Not related to clearing: the midnight Eastern empty did not run | Retention deletes them after a week, Level 1 at once; check the app's TRUNCATE right (§9) |

## 12. The scripts

All five live in `tools/db/` and need psql 10 or later for `\if` and `\gset`. Each starts with a comment that says what it does and how to run it.

| File | What it does |
| --- | --- |
| `tools/db/rtm_retention.sh` | Nightly: backup, check the backup, run `rtm_retention.sql`, remove dumps older than 30 days |
| `tools/db/rtm_retention.sql` | Deletes activity older than `keep_days` (default 7), open or not; keeps only the newest call-out |
| `tools/db/rtm_reset_incidents.sql` | One-off: deletes every incident and restarts incident numbers at 0001. App stopped |
| `tools/db/rtm_clear_data.sql` | Full clear, Level 1 (default) or Level 2 with `-v level=2` |
| `tools/db/rtm_full_reset.sql` | Level 3: drops all 25 tables and the migration history |

If a later migration adds a table, add it to the clear scripts in the same PR, at the right level, and decide whether retention should delete its old rows.
