#!/usr/bin/env bash
set -euo pipefail
: "${BACKUP_FILE:?Set BACKUP_FILE to an encrypted .dump.age backup}"
: "${AGE_IDENTITY:?Set AGE_IDENTITY to the private identity file path}"
: "${RESTORE_DATABASE_URL:?Set RESTORE_DATABASE_URL to an isolated empty restore database}"
command -v age >/dev/null; command -v pg_restore >/dev/null
[[ -f "$BACKUP_FILE" && -f "$AGE_IDENTITY" && -f "$BACKUP_FILE.sha256" ]]
( cd "$(dirname "$BACKUP_FILE")" && sha256sum --check "$(basename "$BACKUP_FILE").sha256" )
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
age -d -i "$AGE_IDENTITY" "$BACKUP_FILE" > "$tmp"
pg_restore --exit-on-error --no-owner --no-acl --clean --if-exists --dbname="$RESTORE_DATABASE_URL" "$tmp"
psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT current_database(), count(*) FROM information_schema.tables WHERE table_schema='public';"
echo 'Restore completed. Application-level validation and sign-off are still required.'
