#!/usr/bin/env bash
# Dumps the MariaDB database defined in scripts/backup.env, compresses it, and
# writes a checksum alongside it. See docs/backup-recovery.md.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$SCRIPT_DIR/backup.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE — copy scripts/backup.env.example and fill in values." >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

: "${DB_HOST:?DB_HOST is required in scripts/backup.env}"
: "${DB_NAME:?DB_NAME is required in scripts/backup.env}"
: "${DB_USER:?DB_USER is required in scripts/backup.env}"
: "${DB_PASSWORD:?DB_PASSWORD is required in scripts/backup.env}"
DB_PORT="${DB_PORT:-3306}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups/db}"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
DUMP_FILE="$BACKUP_DIR/${DB_NAME}_${TIMESTAMP}.sql.gz"

echo "Backing up database '$DB_NAME' from $DB_HOST:$DB_PORT..."
MYSQL_PWD="$DB_PASSWORD" mysqldump \
  -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" \
  --single-transaction --routines --triggers --events \
  "$DB_NAME" | gzip > "$DUMP_FILE"

(cd "$BACKUP_DIR" && sha256sum "$(basename "$DUMP_FILE")" > "$(basename "$DUMP_FILE").sha256")

echo "Wrote $DUMP_FILE"
echo "Wrote $DUMP_FILE.sha256"

if [ "$RETENTION_DAYS" -gt 0 ]; then
  echo "Pruning backups older than $RETENTION_DAYS days in $BACKUP_DIR..."
  find "$BACKUP_DIR" -maxdepth 1 -name "${DB_NAME}_*.sql.gz*" -mtime "+${RETENTION_DAYS}" -print -delete
fi

echo "Database backup complete."
