-- =====================================================================
-- RTM Console: clear the data in rtm_console, keep the tables
-- =====================================================================
-- Run with psql, as the owner rtm_migrator (or as the master login after
-- SET ROLE rtm_migrator). rtm_app cannot run this: it has no TRUNCATE
-- except on source_event_stream.
--
--   Level 1 (default): activity only
--     call-outs, incidents, shifts, strikes, raw events, alert log,
--     desktop-alert subscriptions, sign-in sessions, audit trail.
--     KEEPS: people, queues, the WFM queue map, Tower/Sub-Tower/LOB,
--            rule overrides, rule edits, routes, orgs, status mapping.
--
--   Level 2: Level 1 + everything the floor and the mapping upload fill
--     also clears people, queues, queue membership, the queue map,
--     Tower/Sub-Tower/LOB and rule overrides.
--     KEEPS: reference data from the migrations (regions, orgs, routes,
--            the 14 rules and any admin edits to them, status mapping)
--            and the migration history, so no db:migrate is needed.
--
-- Usage:
--   psql "<connection>" -v level=1 -f rtm_clear_data.sql
--   psql "<connection>" -v level=2 -f rtm_clear_data.sql
--
-- Everything runs in one transaction: if any statement fails, nothing
-- is cleared.
-- =====================================================================

\set ON_ERROR_STOP on

\if :{?level}
\else
  \set level 1
\endif

-- Refuse to run anywhere except rtm_console / rtm_console_test.
SELECT current_database() IN ('rtm_console', 'rtm_console_test') AS right_db \gset
\if :right_db
\else
  \echo 'STOP: connected to the wrong database. Connect to rtm_console.'
  \quit
\endif

\echo
\echo '== Row counts BEFORE =='
SELECT 'shift' AS tbl, count(*) FROM shift
UNION ALL SELECT 'monitoring_instance', count(*) FROM monitoring_instance
UNION ALL SELECT 'incident_log',        count(*) FROM incident_log
UNION ALL SELECT 'notification_log',    count(*) FROM notification_log
UNION ALL SELECT 'source_event_stream', count(*) FROM source_event_stream
UNION ALL SELECT 'audit_event',         count(*) FROM audit_event
UNION ALL SELECT 'app_session',         count(*) FROM app_session
UNION ALL SELECT 'push_subscription',   count(*) FROM push_subscription
UNION ALL SELECT 'person',              count(*) FROM person
UNION ALL SELECT 'queue',               count(*) FROM queue
UNION ALL SELECT 'queue_lob_map',       count(*) FROM queue_lob_map
UNION ALL SELECT 'rule_override',       count(*) FROM rule_override;

BEGIN;

-- ---------------------------------------------------------------------
-- Level 1: activity. These tables only point at each other and at the
-- tables we keep, so one TRUNCATE clears them all. RESTART IDENTITY
-- resets shift_id, instance_id (call-out numbers), incident_id,
-- audit_id and event_id. notification_log's monthly partitions are
-- emptied with it. incident_counter is emptied, so incident numbers
-- start again at INC-<year>-0001.
-- ---------------------------------------------------------------------
TRUNCATE TABLE
  source_event_stream,
  notification_log,
  incident_log,
  incident_counter,
  monitoring_instance,
  agent_rule_state,
  shift,
  push_subscription,
  app_session,
  audit_event
RESTART IDENTITY;

-- ---------------------------------------------------------------------
-- Level 2: people, queues, the queue map and the groupings.
-- rule_version.changed_by and status_mapping.updated_by point at person,
-- so TRUNCATE on person is refused (and CASCADE would wipe the rules).
-- Unlink those two columns, then DELETE child tables before parents.
-- ---------------------------------------------------------------------
SELECT (:level = 2) AS do_level2 \gset
\if :do_level2
  UPDATE rule_version   SET changed_by = NULL WHERE changed_by IS NOT NULL;
  UPDATE status_mapping SET updated_by = NULL WHERE updated_by IS NOT NULL;

  DELETE FROM rule_override;
  DELETE FROM queue_member;
  DELETE FROM queue_lob_map;
  DELETE FROM queue;
  DELETE FROM person;      -- supervisor FK is deferred, so self-links are fine
  DELETE FROM lob;
  DELETE FROM sub_tower;
  DELETE FROM tower;

  ALTER TABLE rule_override ALTER COLUMN override_id  RESTART;
  ALTER TABLE lob           ALTER COLUMN lob_id       RESTART;
  ALTER TABLE sub_tower     ALTER COLUMN sub_tower_id RESTART;
  ALTER TABLE tower         ALTER COLUMN tower_id     RESTART;
\endif

COMMIT;

\echo
\echo '== Row counts AFTER =='
SELECT 'shift' AS tbl, count(*) FROM shift
UNION ALL SELECT 'monitoring_instance', count(*) FROM monitoring_instance
UNION ALL SELECT 'incident_log',        count(*) FROM incident_log
UNION ALL SELECT 'notification_log',    count(*) FROM notification_log
UNION ALL SELECT 'source_event_stream', count(*) FROM source_event_stream
UNION ALL SELECT 'audit_event',         count(*) FROM audit_event
UNION ALL SELECT 'app_session',         count(*) FROM app_session
UNION ALL SELECT 'push_subscription',   count(*) FROM push_subscription
UNION ALL SELECT 'person',              count(*) FROM person
UNION ALL SELECT 'queue',               count(*) FROM queue
UNION ALL SELECT 'queue_lob_map',       count(*) FROM queue_lob_map
UNION ALL SELECT 'rule_override',       count(*) FROM rule_override;

\echo
\echo '== Reference data still there (expect regions 2, orgs 3, routes 5, rules 14) =='
SELECT (SELECT count(*) FROM genesys_region)     AS regions,
       (SELECT count(*) FROM genesys_org)        AS orgs,
       (SELECT count(*) FROM notification_route) AS routes,
       (SELECT count(*) FROM rules_master)       AS rules,
       (SELECT count(*) FROM status_mapping)     AS status_rows;
