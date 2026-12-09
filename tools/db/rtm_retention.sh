#!/usr/bin/env bash
# =====================================================================
# RTM Console: nightly backup, then 7-day retention.
# =====================================================================
# 1. Backs up the whole rtm_console database with pg_dump (custom format)
#    and checks the file can be read. If either fails, it stops: no backup,
#    no delete.
# 2. Runs rtm_retention.sql, which deletes floor activity older than
#    KEEP_DAYS Eastern days (see that file for what it keeps).
# 3. Deletes backups older than BACKUP_DAYS days. The newest is always kept.
#
# Settings, from the environment:
#   RTM_DB       libpq connection string, as rtm_migrator (required).
#                The password comes from ~/.pgpass, never from here.
#   KEEP_DAYS    days of activity to keep in the database (default 7)
#   BACKUP_DIR   where the dumps go (default ~/rtm_backups)
#   BACKUP_DAYS  days of dumps to keep (default 30)
#
# Run by hand:  RTM_DB="host=... dbname=rtm_console user=rtm_migrator ..." tools/db/rtm_retention.sh
# Run by cron:  see docs/database-reset-guide.md, section 3.3.
# =====================================================================
set -euo pipefail

: "${RTM_DB:?Set RTM_DB to the rtm_console connection string (see docs/database-reset-guide.md)}"
KEEP_DAYS="${KEEP_DAYS:-7}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/rtm_backups}"
BACKUP_DAYS="${BACKUP_DAYS:-30}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The dumps hold Domain IDs and names: only this user can read them.
umask 077
mkdir -p "$BACKUP_DIR"

db="$(psql "$RTM_DB" -X -A -t -c "SELECT current_database()")"
case "$db" in
  rtm_console|rtm_console_test) ;;
  *) echo "$(date -Is) STOP: RTM_DB points at '$db', not rtm_console" >&2; exit 1 ;;
esac

file="$BACKUP_DIR/rtm_console_$(date +%F_%H%M).dump"
trap 'rm -f "$file.part"' EXIT

echo "$(date -Is) backup to $file"
pg_dump "$RTM_DB" --format=custom --file="$file.part"
pg_restore --list "$file.part" > /dev/null
mv "$file.part" "$file"
echo "$(date -Is) backup done, $(du -h "$file" | cut -f1)"

echo "$(date -Is) retention: keeping $KEEP_DAYS days"
psql "$RTM_DB" -X -v keep_days="$KEEP_DAYS" -f "$HERE/rtm_retention.sql"

echo "$(date -Is) removing backups older than $BACKUP_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -name 'rtm_console_*.dump' -mtime +"$BACKUP_DAYS" -print -delete

echo "$(date -Is) done"
