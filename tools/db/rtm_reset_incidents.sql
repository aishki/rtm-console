-- =====================================================================
-- RTM Console: delete every incident and restart incident numbers.
-- =====================================================================
-- Empties incident_log (Open, Investigating and Closed alike) and
-- incident_counter, so the next incident is INC-<year>-0001 again.
-- Call-outs, strikes, alerts and everything else stay.
--
-- Run it with the app STOPPED: the running engine holds the incidents and
-- the counter in memory and would write the old number back. The script
-- refuses to run while rtm_app has a connection open. Take a backup first
-- (tools/db/rtm_retention.sh takes one).
--
-- Usage:
--   sudo -n -u ubuntu app-ctl stop rtm
--   psql "<connection>" -X -f rtm_reset_incidents.sql
--   sudo -n -u ubuntu app-ctl start rtm
-- =====================================================================

\set ON_ERROR_STOP on

SELECT current_database() IN ('rtm_console', 'rtm_console_test') AS right_db \gset
\if :right_db
\else
  \echo 'STOP: connected to the wrong database. Connect to rtm_console.'
  \quit
\endif

SELECT count(*) = 0 AS app_stopped FROM pg_stat_activity
WHERE usename = 'rtm_app' AND datname = current_database() \gset
\if :app_stopped
\else
  \echo 'STOP: the app (rtm_app) is still connected. Stop it first: sudo -n -u ubuntu app-ctl stop rtm'
  \quit
\endif

\echo
\echo '== Before =='
SELECT (SELECT count(*) FROM incident_log)                                AS incidents,
       (SELECT count(*) FROM incident_log WHERE status <> 'Closed')       AS not_closed,
       (SELECT string_agg(year || ': ' || last_value, ', ') FROM incident_counter) AS counter;

BEGIN;
DELETE FROM incident_log;
DELETE FROM incident_counter;
COMMIT;

\echo
\echo '== After (expect 0 incidents and no counter: the next one is INC-<year>-0001) =='
SELECT (SELECT count(*) FROM incident_log)     AS incidents,
       (SELECT count(*) FROM incident_counter) AS counter_rows;
