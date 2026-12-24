#!/usr/bin/env bash
set -euo pipefail

DUMP_FILE="${1:?Usage: ./scripts/restore-db.sh <path-to-dump-file>}"
if [ ! -f "$DUMP_FILE" ]; then
  echo "Dump file not found: $DUMP_FILE" >&2
  exit 1
fi

cat "$DUMP_FILE" | docker exec -i infa-qt-postgres pg_restore \
  -U "${POSTGRES_USER:-infa_qt}" \
  -d "${POSTGRES_DB:-infa_qt}" \
  --clean --if-exists

echo "Database restored from $DUMP_FILE"
