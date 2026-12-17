# #!/bin/bash
# # FILE: server/scripts/backupDatabase.sh
# # PURPOSE: Daily automated backup of the production MongoDB database, with
# # automatic cleanup of old backups so the VPS disk never fills up.
# #
# # SETUP (run once on the production VPS):
# #   1. chmod +x server/scripts/backupDatabase.sh
# #   2. Add to root's crontab (crontab -e):
# #        0 2 * * * /path/to/server/scripts/backupDatabase.sh >> /var/log/mongo-backup.log 2>&1
# #      (runs every day at 2 AM; the log line lets you check for failures)
# #
# # RESTORE (if you ever need it):
# #   mongorestore --db sanwariyas /var/backups/mongo/2026-09-25/sanwariyas

# set -euo pipefail

# DB_NAME="sanwariyas"
# BACKUP_ROOT="/var/backups/mongo"
# RETENTION_DAYS=30
# TODAY=$(date +%F)
# DEST="$BACKUP_ROOT/$TODAY"

# mkdir -p "$BACKUP_ROOT"

# echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting backup of '$DB_NAME' to $DEST"

# if mongodump --db "$DB_NAME" --out "$DEST"; then
#   echo "[$(date '+%Y-%m-%d %H:%M:%S')] Backup succeeded."
# else
#   echo "[$(date '+%Y-%m-%d %H:%M:%S')] BACKUP FAILED — check mongodump output above."
#   exit 1
# fi

# # Delete backup folders older than RETENTION_DAYS, so disk usage stays
# # bounded. Only touches directories directly under BACKUP_ROOT that look
# # like dated backups (YYYY-MM-DD), never anything else.
# find "$BACKUP_ROOT" -maxdepth 1 -type d -name "20*-*-*" -mtime "+$RETENTION_DAYS" -print -exec rm -rf {} \;

# echo "[$(date '+%Y-%m-%d %H:%M:%S')] Cleanup of backups older than $RETENTION_DAYS days complete."





#!/bin/bash
# FILE: server/scripts/backupDatabase.sh
# Daily backup of the MongoDB the app REALLY uses (MONGODB_URI from server/.env).
# Cron:  0 2 * * * /path/to/server/scripts/backupDatabase.sh >> /var/log/mongo-backup.log 2>&1
# NOTE: MongoDB only. R2 / uploads images are NOT included. Copy backups OFF the server too.
# RESTORE: mongorestore --uri="$MONGODB_URI" --gzip --archive=/var/backups/mongo/<date>/db.archive.gz --drop
#          (test on a TEST database first!)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ENV_FILE:-$SCRIPT_DIR/../.env}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/mongo}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
TODAY=$(date +%F)
DEST="$BACKUP_ROOT/$TODAY"

URI="${MONGODB_URI:-}"
if [ -z "$URI" ] && [ -f "$ENV_FILE" ]; then
  URI=$(grep -E '^[[:space:]]*MONGODB_URI=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '\r"' | sed -E "s/^[[:space:]]+|[[:space:]]+$//g; s/^'//; s/'$//")
fi
if [ -z "$URI" ]; then
  echo "[$(date '+%F %T')] MONGODB_URI not found (env or $ENV_FILE). Aborting." >&2
  exit 1
fi

mkdir -p "$DEST"
echo "[$(date '+%F %T')] Starting backup to $DEST"

if mongodump --uri="$URI" --gzip --archive="$DEST/db.archive.gz"; then
  SIZE=$(stat -c %s "$DEST/db.archive.gz" 2>/dev/null || echo 0)
  if [ "$SIZE" -lt 1024 ]; then
    echo "[$(date '+%F %T')] BACKUP FAILED — archive is suspiciously small (${SIZE} bytes)." >&2
    exit 1
  fi
  echo "[$(date '+%F %T')] Backup succeeded (${SIZE} bytes)."
else
  echo "[$(date '+%F %T')] BACKUP FAILED — check mongodump output above." >&2
  exit 1
fi

find "$BACKUP_ROOT" -maxdepth 1 -type d -name "20*-*-*" -mtime "+$RETENTION_DAYS" -print -exec rm -rf {} \;
echo "[$(date '+%F %T')] Cleanup of backups older than $RETENTION_DAYS days complete." 