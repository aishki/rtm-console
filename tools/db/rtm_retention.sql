-- =====================================================================
-- RTM Console: 7-day retention. Delete floor activity older than a week.
-- =====================================================================
-- Run it with tools/db/rtm_retention.sh, which takes a backup first and
-- stops if the backup fails. Run it on its own only right after a backup.
--
-- Keeps today and the keep_days Eastern days before it (default 7), and
-- deletes older rows from:
--   monitoring_instance  call-outs, open or acknowledged
--   incident_log         incidents, whatever their status
--   notification_log     alerts sent before the cutoff
--   agent_rule_state     strikes
--   shift                closed days with nothing left in them
--   source_event_stream  raw feed events (normally emptied at midnight)
--   audit_event          the audit trail
--   app_session          sign-in sessions that expired before the cutoff
--
-- Never deletes, whatever their age:
--   - the newest call-out: the app numbers new call-outs from it;
--   - people, queues, the queue map, Tower/Sub-Tower/LOB, rules, rule
--     overrides, routes, orgs, status mapping, push subscriptions and
--     incident_counter (so call-out and incident numbers never repeat).
--
-- Safe while the app is running: an ack, comment, incident change or alert
-- for a call-out or incident that is gone changes nothing and fails nothing
-- (lib/store/floor.ts). The engine keeps showing old open call-outs and
-- incidents until its next restart, which no longer loads them.
-- Needs DELETE on those tables (rtm_migrator has it).
--
-- Usage:
--   psql "<connection>" -X -v keep_days=7 -f rtm_retention.sql
-- =====================================================================

\set ON_ERROR_STOP on

\if :{?keep_days}
\else
  \set keep_days 7
\endif

-- Refuse to run anywhere except rtm_console / rtm_console_test.
SELECT current_database() IN ('rtm_console', 'rtm_console_test') AS right_db \gset
\if :right_db
\else
  \echo 'STOP: connected to the wrong database. Connect to rtm_console.'
  \quit
\endif

SELECT (:keep_days)::int >= 1 AS days_ok \gset
\if :days_ok
\else
  \echo 'STOP: keep_days must be 1 or more.'
  \quit
\endif

-- The cutoff is an Eastern midnight, as the floor's days are.
SELECT (now() AT TIME ZONE 'America/New_York')::date - (:keep_days)::int AS cutoff_date \gset
SELECT (:'cutoff_date'::date::timestamp AT TIME ZONE 'America/New_York') AS cutoff_ts \gset

\echo
\echo '== Deleting activity from before' :cutoff_date '(Eastern), keeping' :keep_days 'days =='

BEGIN;

-- Call-outs and what hangs off them. One statement, so the foreign keys
-- are checked once, after all three deletes.
WITH old AS (
  SELECT mi.instance_id
  FROM monitoring_instance mi
  JOIN shift s ON s.shift_id = mi.shift_id
  WHERE s.shift_date < :'cutoff_date'
    AND mi.instance_id < (SELECT max(instance_id) FROM monitoring_instance)
),
alerts AS (
  DELETE FROM notification_log
  WHERE notification_ts < :'cutoff_ts'
     OR instance_id IN (SELECT instance_id FROM old)
  RETURNING 1
),
incidents AS (
  DELETE FROM incident_log
  WHERE instance_id IN (SELECT instance_id FROM old)
     OR shift_id IN (SELECT shift_id FROM shift WHERE shift_date < :'cutoff_date')
  RETURNING 1
),
callouts AS (
  DELETE FROM monitoring_instance WHERE instance_id IN (SELECT instance_id FROM old) RETURNING 1
)
SELECT (SELECT count(*) FROM callouts)  AS callouts_deleted,
       (SELECT count(*) FROM incidents) AS incidents_deleted,
       (SELECT count(*) FROM alerts)    AS alerts_deleted;

-- Strikes, the old days themselves, raw events, audit rows and sessions.
WITH strikes AS (
  DELETE FROM agent_rule_state
  WHERE shift_id IN (SELECT shift_id FROM shift WHERE shift_date < :'cutoff_date')
  RETURNING 1
),
days AS (
  DELETE FROM shift s
  WHERE s.shift_date < :'cutoff_date'
    AND s.status = 'closed'
    AND NOT EXISTS (SELECT 1 FROM monitoring_instance mi WHERE mi.shift_id = s.shift_id)
    AND NOT EXISTS (SELECT 1 FROM incident_log il WHERE il.shift_id = s.shift_id)
  RETURNING 1
),
events AS (
  DELETE FROM source_event_stream WHERE event_ts < :'cutoff_ts' RETURNING 1
),
audit AS (
  DELETE FROM audit_event WHERE "at" < :'cutoff_ts' RETURNING 1
),
sessions AS (
  DELETE FROM app_session WHERE expires_at < :'cutoff_ts' RETURNING 1
)
SELECT (SELECT count(*) FROM strikes)  AS strikes_deleted,
       (SELECT count(*) FROM days)     AS days_deleted,
       (SELECT count(*) FROM events)   AS events_deleted,
       (SELECT count(*) FROM audit)    AS audit_deleted,
       (SELECT count(*) FROM sessions) AS sessions_deleted;

COMMIT;

\echo
\echo '== Kept from before the cutoff (only the newest call-out, if it is old) =='
SELECT (SELECT count(*) FROM monitoring_instance mi JOIN shift s ON s.shift_id = mi.shift_id
         WHERE s.shift_date < :'cutoff_date') AS old_callouts_kept,
       (SELECT count(*) FROM incident_log il JOIN shift s ON s.shift_id = il.shift_id
         WHERE s.shift_date < :'cutoff_date') AS old_incidents_kept,
       (SELECT min(shift_date) FROM shift)    AS oldest_day_left;

\echo
\echo '== Reference data still there (expect regions 2, orgs 3, routes 5, rules 14) =='
SELECT (SELECT count(*) FROM genesys_region)     AS regions,
       (SELECT count(*) FROM genesys_org)        AS orgs,
       (SELECT count(*) FROM notification_route) AS routes,
       (SELECT count(*) FROM rules_master)       AS rules;
