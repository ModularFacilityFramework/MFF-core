#!/usr/bin/env bash
# Restores a database dump created by db_backup.sh. Verifies the checksum when
# a .sha256 sidecar file is present, then prompts for confirmation before
# overwriting the target database. See docs/backup-recovery.md.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/backup.env"

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 <path-to-backup.sql.gz>" >&2
  exit 1
fi
DUMP_FILE="$1"

if [ ! -f "$DUMP_FILE" ]; then
  echo "Backup file not found: $DUMP_FILE" >&2
  exit 1
fi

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

if [ -f "$DUMP_FILE.sha256" ]; then
  echo "Verifying checksum..."
  if ! (cd "$(dirname "$DUMP_FILE")" && sha256sum -c "$(basename "$DUMP_FILE").sha256"); then
    echo "Checksum verification FAILED — refusing to restore a possibly corrupted backup." >&2
    exit 1
  fi
else
  echo "No .sha256 sidecar found for $DUMP_FILE — skipping checksum verification."
fi

echo ""
echo "This will OVERWRITE the contents of database '$DB_NAME' on $DB_HOST:$DB_PORT"
echo "with the contents of: $DUMP_FILE"
read -r -p "Type 'yes' to continue: " CONFIRM
if [ "$CONFIRM" != "yes" ]; then
  echo "Aborted."
  exit 1
fi

echo "Restoring..."
gunzip -c "$DUMP_FILE" | MYSQL_PWD="$DB_PASSWORD" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" "$DB_NAME"

echo "Restore complete."
