#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${DATABASE_URL:?Set DATABASE_URL using a secret manager}"
: "${BACKUP_DIR:?Set BACKUP_DIR to a protected backup directory}"
: "${AGE_RECIPIENT:?Set AGE_RECIPIENT to the backup public recipient key}"
command -v pg_dump >/dev/null || { echo 'pg_dump is required' >&2; exit 1; }
command -v age >/dev/null || { echo 'age is required for encryption' >&2; exit 1; }
mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
file="$BACKUP_DIR/ucp-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
tmp="$file.partial"
trap 'rm -f "$tmp"' EXIT
pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" | age -r "$AGE_RECIPIENT" -o "$tmp"
test -s "$tmp" && mv "$tmp" "$file" && chmod 600 "$file"
( cd "$BACKUP_DIR" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256" )  # relative name: still verifiable after an offsite copy
echo "Encrypted backup created: $file"
# Optional dead-man switch (e.g. Healthchecks.io, Better Stack heartbeat, Cronitor): ping only after
# success, so an alert fires when backups STOP arriving. The URL is a secret; keep it out of logs.
if [[ -n "${BACKUP_HEARTBEAT_URL:-}" ]]; then
  curl -fsS -m 15 --retry 3 -o /dev/null "$BACKUP_HEARTBEAT_URL" || echo "Warning: backup heartbeat ping failed" >&2
fi
