-- =====================================================================
-- RTM Console: FULL RESET (Level 3) - drop every RTM table
-- =====================================================================
-- Drops all 25 tables and the migration history, so the next
-- `npm run db:migrate` rebuilds a brand-new database: default rules,
-- routes, orgs, regions and status mapping come back at version 1, and
-- any admin rule edits are lost.
--
-- Keeps: the rtm_console database, the rtm_app / rtm_migrator roles,
-- their passwords, CONNECT grants and the default privileges, so you do
-- NOT redo the pgAdmin setup steps.
--
-- Run as rtm_migrator (the owner of the tables):
--   psql "<connection as rtm_migrator>" -f rtm_full_reset.sql
-- then:
--   npm run db:migrate
-- =====================================================================

\set ON_ERROR_STOP on

SELECT current_database() IN ('rtm_console', 'rtm_console_test') AS right_db \gset
\if :right_db
\else
  \echo 'STOP: connected to the wrong database. Connect to rtm_console.'
  \quit
\endif

BEGIN;

-- notification_log is partitioned; dropping it drops every
-- notification_log_YYYY_MM partition and the default partition too.
DROP TABLE IF EXISTS
  source_event_stream,
  notification_log,
  incident_log,
  incident_counter,
  monitoring_instance,
  agent_rule_state,
  shift,
  app_session,
  push_subscription,
  rule_override,
  queue_member,
  queue_lob_map,
  queue,
  person,
  lob,
  sub_tower,
  tower,
  audit_event,
  status_mapping,
  rule_version,
  rules_master,
  notification_route_step,
  notification_route,
  genesys_org,
  genesys_region,
  kysely_migration,
  kysely_migration_lock
CASCADE;

COMMIT;

\echo
\echo '== Tables left in public (expect none) =='
SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;
\echo 'Now run: npm run db:migrate'
