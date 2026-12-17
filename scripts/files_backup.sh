#!/usr/bin/env bash
# Archives the backend's private uploads directory as a tar.gz, with a checksum
# sidecar and retention pruning. See docs/backup-recovery.md.
#
# Covers the private, encrypted-at-rest uploads directory (UPLOAD_DIR_NAME) and the daily reports' PDFs
# (daily-reports/, encrypted the same way; their data is in the database).
# The public branding-assets directory (public-uploads/) is derived output —
# it's re-copied from the private uploads automatically whenever preferences are
# saved, so it doesn't need its own backup.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$SCRIPT_DIR/backup.env"
BACKEND_ENV_FILE="$ROOT_DIR/App_backend/.env"

if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi

RETENTION_DAYS="${RETENTION_DAYS:-7}"
FILES_BACKUP_DIR="${FILES_BACKUP_DIR:-$ROOT_DIR/backups/files}"

if [ -z "${UPLOAD_DIR_NAME:-}" ] && [ -f "$BACKEND_ENV_FILE" ]; then
  UPLOAD_DIR_NAME="$(grep -E '^UPLOAD_DIR_NAME=' "$BACKEND_ENV_FILE" | tail -1 | cut -d= -f2-)"
fi
UPLOAD_DIR_NAME="${UPLOAD_DIR_NAME:-uploads}"

UPLOADS_PATH="$ROOT_DIR/App_backend/$UPLOAD_DIR_NAME"
if [ ! -d "$UPLOADS_PATH" ]; then
  echo "Uploads directory not found: $UPLOADS_PATH" >&2
  exit 1
fi

mkdir -p "$FILES_BACKUP_DIR"

TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
ARCHIVE_FILE="$FILES_BACKUP_DIR/${UPLOAD_DIR_NAME}_${TIMESTAMP}.tar.gz"

echo "Archiving $UPLOADS_PATH..."
FOLDERS=("$UPLOAD_DIR_NAME")
if [ -d "$ROOT_DIR/App_backend/daily-reports" ]; then FOLDERS+=("daily-reports"); fi
tar -C "$ROOT_DIR/App_backend" -czf "$ARCHIVE_FILE" "${FOLDERS[@]}"

(cd "$FILES_BACKUP_DIR" && sha256sum "$(basename "$ARCHIVE_FILE")" > "$(basename "$ARCHIVE_FILE").sha256")

echo "Wrote $ARCHIVE_FILE"
echo "Wrote $ARCHIVE_FILE.sha256"

if [ "$RETENTION_DAYS" -gt 0 ]; then
  echo "Pruning file backups older than $RETENTION_DAYS days in $FILES_BACKUP_DIR..."
  find "$FILES_BACKUP_DIR" -maxdepth 1 -name "${UPLOAD_DIR_NAME}_*.tar.gz*" -mtime "+${RETENTION_DAYS}" -print -delete
fi

echo "Files backup complete."
