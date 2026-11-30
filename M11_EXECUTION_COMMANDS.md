# M11 execution command quick reference

Run only in a disposable test checkout/environment. The full prerequisites, expected results, and test cases are in `M11_EXECUTION_ACCEPTANCE_TEST_PACK.md`.

```bash
# Record toolchain
node --version
npm --version
docker --version
docker compose version

# Generate genuine lockfile (registry access required)
npm install --package-lock-only --ignore-scripts --no-audit --no-fund

# Clean dependency install and application gates
npm ci
npm run typecheck
npm test
npm run build

# Start local disposable dependencies (development credentials only)
docker compose up -d postgres redis
docker compose ps

# Apply DB migrations after owner/migrator/runtime roles are provisioned
npm run db:migrate

# Readiness check (configure the documented environment first)
bash scripts/check-readiness.sh

# Shell syntax checks; these do not replace runtime backup/restore tests
bash -n scripts/backup-encrypted.sh scripts/restore-drill.sh scripts/check-readiness.sh scripts/generate-lockfile.sh
```

Never paste credentials into terminal transcripts or commit `.env` files. Do not run database role/bootstrap or restore operations against production without an approved change window and tested recovery plan.
