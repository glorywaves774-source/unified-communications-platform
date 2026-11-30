#!/usr/bin/env bash
# Local encrypted backup + isolated restore drill with application-level validation.
# Required env: ADMIN_URL (superuser/admin on the server, used only to create the
# isolated restore DB and re-apply role hardening), SOURCE_DB, BACKUP_URL (ucp_backup
# login, BYPASSRLS), API_URL_TEMPLATE (ucp_api URL with DBNAME placeholder).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$REPO"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
RESTORE_DB="ucp_restore_drill_$(date -u +%s)"
SMOKE_EMAIL="dr-$(date -u +%s)@example.test"; SMOKE_PASSWORD="dr-drill-password-$RANDOM$RANDOM"
export SMOKE_EMAIL SMOKE_PASSWORD
age-keygen -o "$WORK/identity.txt" 2>"$WORK/pub.txt"; RECIPIENT=$(grep -o 'age1[0-9a-z]*' "$WORK/pub.txt")

echo "[1] seed known user via API"; DATABASE_URL="${API_URL_TEMPLATE/DBNAME/$SOURCE_DB}" npx tsx tests/dr/seed-user.ts
psql "$BACKUP_URL" -Atc "SELECT relname||'='||n_live_tup FROM pg_stat_user_tables ORDER BY 1" >/dev/null
count_rows() { psql "$1" -At -v ON_ERROR_STOP=1 <<'SQL'
SET row_security = off;
DO $$ DECLARE t record; n bigint; BEGIN
  CREATE TEMP TABLE _counts(t text, n bigint);
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1 LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', t.tablename) INTO n; INSERT INTO _counts VALUES (t.tablename, n);
  END LOOP; END $$;
SELECT t||'='||n FROM _counts ORDER BY t;
SQL
}
count_rows "$BACKUP_URL" > "$WORK/source.counts"

echo "[2] encrypted backup as ucp_backup"; T0=$(date +%s.%N)
DATABASE_URL="$BACKUP_URL" BACKUP_DIR="$WORK/out" AGE_RECIPIENT="$RECIPIENT" bash scripts/backup-encrypted.sh
BACKUP_FILE=$(ls "$WORK"/out/*.dump.age); T1=$(date +%s.%N)
echo "    size=$(stat -c %s "$BACKUP_FILE") bytes"
if head -c 5 "$BACKUP_FILE" | grep -q PGDMP; then echo "FAIL: backup is not encrypted"; exit 1; fi
echo "    plaintext PGDMP header absent (file is encrypted)"

echo "[3] tamper detection"; cp "$BACKUP_FILE" "$WORK/tampered.dump.age"; printf 'X' | dd of="$WORK/tampered.dump.age" bs=1 seek=200 conv=notrunc 2>/dev/null
sed "s#$(basename "$BACKUP_FILE")#tampered.dump.age#" "$BACKUP_FILE.sha256" | sed "s#$WORK/out/#$WORK/#" > "$WORK/tampered.dump.age.sha256"
if (cd "$WORK" && sha256sum --check --quiet tampered.dump.age.sha256 2>/dev/null); then echo "FAIL: tampering not detected"; exit 1; fi
echo "    tampered copy rejected by checksum"

echo "[4] isolated restore into $RESTORE_DB"; psql "$ADMIN_URL" -qc "CREATE DATABASE $RESTORE_DB"
RESTORE_URL="${ADMIN_URL%/*}/$RESTORE_DB"; T2=$(date +%s.%N)
BACKUP_FILE="$BACKUP_FILE" AGE_IDENTITY="$WORK/identity.txt" RESTORE_DATABASE_URL="$RESTORE_URL" bash scripts/restore-drill.sh
psql "$RESTORE_URL" -qv ON_ERROR_STOP=1 -f database/operations/secure_roles.sql >/dev/null
psql "$RESTORE_URL" -qc "GRANT CONNECT ON DATABASE $RESTORE_DB TO ucp_api"; T3=$(date +%s.%N)

echo "[5] row-count integrity (every table)"; count_rows "$RESTORE_URL" > "$WORK/restore.counts"
if diff "$WORK/source.counts" "$WORK/restore.counts"; then echo "    $(wc -l < "$WORK/source.counts") tables identical"; else echo "FAIL: row counts differ"; exit 1; fi

echo "[6] security posture re-verified on restored DB"
psql "${API_URL_TEMPLATE/DBNAME/$RESTORE_DB}" -v ON_ERROR_STOP=1 -f tests/db/verify_security.sql 2>&1 | grep -E "PASS|FAIL|ALL"

echo "[7] application smoke: pre-backup user logs in against restored DB as ucp_api"
DATABASE_URL="${API_URL_TEMPLATE/DBNAME/$RESTORE_DB}" npx tsx tests/dr/login-smoke.ts

printf "[timing] backup=%.2fs restore+harden=%.2fs\n" "$(echo "$T1-$T0" | bc)" "$(echo "$T3-$T2" | bc)"
psql "$ADMIN_URL" -qc "DROP DATABASE $RESTORE_DB WITH (FORCE)"
echo "DRILL PASSED (local single-host drill; production RPO/RTO must be measured on production-sized data and infrastructure)"
