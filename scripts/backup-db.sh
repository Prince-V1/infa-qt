#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-./backups}"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$BACKUP_DIR/infa_qt_${STAMP}.dump"

docker exec infa-qt-postgres pg_dump \
  -U "${POSTGRES_USER:-infa_qt}" \
  -Fc "${POSTGRES_DB:-infa_qt}" > "$OUT_FILE"

echo "Backup saved to $OUT_FILE"
