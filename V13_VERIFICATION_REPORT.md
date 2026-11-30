# Candidate v13: Verification Report

**Package:** `Unified_Communications_Stage_12_M11_Verified_Candidate_v13.zip` · **Version:** 1.2.1 · **Date:** 2026-11-30
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.** Gates G01–G08 and G10 now have local evidence. G09 and G11–G13 are still blocking.

## 1. What changed between v12 and v13

v12 contained source code that had never been installed, compiled, migrated or tested. v13 ran every one of those steps against a real PostgreSQL 16 database. Execution found 13 defect groups. Several of them made the application unusable: the build failed, two migrations failed, every database-backed request hung, and registration returned HTTP 500. All 13 are fixed, and the full sequence was then re-run from a clean copy of the package.

## 2. Verification environment

| Item | Value |
|---|---|
| OS | Linux (Ubuntu 24.04, cloud workspace) |
| Node / npm | v22.23.5 / 10.9.9 |
| PostgreSQL | 16.15. Fresh cluster provisioned like the `postgres:16-alpine` container: superuser `ucp`, database `ucp_dev`, the same init scripts run in `docker-entrypoint-initdb.d` order |
| Browser | Google Chrome driven by Playwright 1.63 |
| Encryption | age 1.1.1 |
| Not available | Docker daemon, Windows, PowerShell. The compose file and `.ps1` runner were not executed (see §6) |

## 3. Results (authoritative run: clean copy of the package plus a fresh database)

| Step | Command | Result | Evidence |
|---|---|---|---|
| Lockfile | `npm install --package-lock-only` (registry-connected) | Generated: lockfile v3, 382 packages, committed | `01-lockfile-generation.log` |
| Clean install | `npm ci` | PASS | `03-npm-ci.log` |
| Typecheck | `npm run typecheck` (API + web) | PASS, 0 errors (v12 had 28) | `04-typecheck.log` |
| Migrations | `npm run db:migrate` as `ucp_migrator` → `SET ROLE ucp_owner` | 15/15 applied on a clean DB. A re-run over a populated DB also passed | `05-…log`, `02-…summary.log` |
| Role hardening | `npm run db:harden` (secure_roles.sql) | PASS | `05-…log` |
| DB security C1–C6 | `npm run db:verify` as `ucp_api` | 6/6 PASS | `05-…log` |
| Audit as owner C7 | `psql -f tests/db/verify_audit_owner.sql` as `ucp_migrator` | PASS | `06-audit-owner-check.log` |
| Automated tests | `npm test` | **27/27 PASS**: 14 unit/API plus 13 integration tests against PostgreSQL as the restricted role | `07-tests-verbose.log` |
| Build | `npm run build` | PASS (API tsc, web vite) | `09-build.log` |
| Dev server | `npm run dev` | API `/health` 200, `/ready` DB connected, web 200, CORS preflight allowed for :5173 | `11-dev-server-smoke.log` |
| Backup/restore drill | `tests/dr/run-local-drill.sh` | PASS (details in §4) | `08-backup-restore-drill.log` |
| Browser auth | `tests/browser/auth_flow.py` (Chrome) | 9/9 PASS | `10-browser-auth-chrome.log`, `screenshots/` |

Negative control: running the security checks as a superuser fails C1, so the checks can fail and do detect a privileged connection.

### Database security checks (`tests/db/`)
- **C1**: The runtime login is not superuser and has no BYPASSRLS, CREATEROLE or CREATEDB. It owns no tables and is not a member of `ucp_owner`.
- **C2**: Every table with a `tenant_id` column has RLS enabled and a policy.
- **C3**: With no tenant context, no tenant rows are visible on any RLS table (fail-closed). This was checked against populated data.
- **C4**: Tenant B cannot read, update, delete or plant (insert) tenant A's rows. Tenant A's data is unchanged afterwards.
- **C5**: The tenant context is transaction-local and is cleared at COMMIT, so it cannot leak through pooled connections.
- **C6**: The runtime role can INSERT into `audit_events` but cannot UPDATE, DELETE or TRUNCATE it.
- **C7**: The append-only trigger also blocks UPDATE, DELETE and TRUNCATE for the table owner.

### Integration tests (`apps/api/test/integration.db.test.ts`)
- Register, then `/me`. Tokens are returned only as cookies.
- Refresh rotates the token. **Replaying a used refresh token revokes the whole session family**, including the legitimate session.
- Login works with the correct password and is rejected (401) with a wrong one. After logout, a stolen copy of the access cookie is rejected.
- A disallowed `Origin` is rejected even with a valid CSRF token. A forged access cookie is rejected.
- Each new organisation gets its own wallet. Each tenant sees only its own wallet and its own organisations.
- Switching into a non-member organisation is denied. Creating a second organisation and switching between them works.
- SMS contacts are tenant-scoped. A tenant admin is refused platform-owner actions. A user cannot revoke another user's session.
- A payment intent requires an idempotency key, the same key returns the same intent, and the wallet is not credited by an intent.
- **Two API replicas share one login limit**: 10 attempts give 401 and the 11th and 12th give 429.

## 4. Backup and restore drill
1. A known user was registered through the real API.
2. An encrypted backup was taken as the dedicated `ucp_backup` identity. The file is age-encrypted: the plaintext `PGDMP` header is absent.
3. Tamper test: altering one byte makes the checksum verification fail.
4. The backup was restored into an isolated new database with `scripts/restore-drill.sh`, and role hardening was re-applied.
5. Row counts matched on **all 63 tables**.
6. Security checks C1–C6 re-passed on the restored database.
7. Application check: the pre-backup user logged in through the API against the restored DB as `ucp_api` (login 200, wallet 200).
8. Local timing: backup 0.10 s, restore plus hardening 0.44 s. These numbers come from a tiny local dataset. **They are not production RPO/RTO.**

## 5. Defects found and fixed in v13

| # | Defect | Impact before the fix | Fix |
|---|---|---|---|
| 1 | `@types/express` v5 used with Express 4 | Build failed (`req.params` typed `string \| string[]`) | Pinned `@types/express@^4.17.21` |
| 2 | `writeAudit()` accepted only `PoolClient` | Build failed (20+ errors) | Accepts `Pool \| PoolClient` |
| 3 | `asyncRoute` dropped the `next` argument | Build failed. On inspection, the shared rate limiter would have called `undefined()` and answered **503 to every API request** | `next` is passed through |
| 4 | Spread typing error in `tenant-context.ts` | Build failed | Typed call |
| 5 | `pgcrypto` created by `ucp_owner`, which lacks CREATE on the database | **Migration 001 failed** (42501) | Extension is installed by the admin in `bootstrap_roles.sql` |
| 6 | `ON CONFLICT (system_key)` against a partial unique index | **Migration 003 failed** (42P10) | Added the matching `WHERE system_key IS NOT NULL` |
| 7 | The tenant-context wrapper replaced `pool.connect` and ignored the callback form that `pg`'s own `Pool.query` uses | **Every unscoped DB query hung forever**, including the rate limiter and login | The callback form is passed through |
| 8 | The tenant-context wrapper left a per-request `query` override on clients returned to the pool | A later request could run under **another tenant's context** | The client is restored on `release()` |
| 9 | RLS blocked the `ensure_tenant_wallet()` trigger (no tenant context exists yet for a new tenant) | **Registration and organisation creation returned 500** | New migration `015`: the trigger function runs as `SECURITY DEFINER` with a pinned `search_path` |
| 10 | A test POSTed without a CSRF token and expected 401 | False test failure (the 403 is correct behaviour) | The test sends a valid CSRF token |
| 11 | Backups were impossible with the runtime role (RLS). The checksum file stored an absolute path | **No complete backup could be taken.** Checksums broke after an offsite copy | Added the `ucp_backup_reader` group and `ucp_backup` (BYPASSRLS) identity. Checksums now use a relative name |
| 12 | The Windows quick-start could not work. Docker created no `ucp_api`/`ucp_migrator` logins, npm workspaces never loaded the root `.env` (API, migrations, tests, Vite), and hardening needed `psql` | `npm run db:migrate` failed on a fresh machine | `database/dev-init/02-dev-logins.sql` is mounted into the container. Added the root `.env` loader, Vite `envDir` and Vitest setup, plus Node-based `db:harden`, `db:verify` and `db:setup` |
| 13 | Portal UI: auth form labels were not linked to their inputs, the organisation selector showed no role, the status message appeared twice, and the health URL was hard-coded | Accessibility failure for screen readers, plus visible UI glitches | `htmlFor`/`id` pairs, role refreshed after sign-in, single `role="status"` message, health URL uses `VITE_API_URL` |

Migrations 001 and 003 were edited in place. This is safe only because they had never successfully executed anywhere. From v13 on, migrations must be treated as immutable, and new changes need new numbered files (as with 015).

## 6. Not verified in v13 (honest limits)
- **Windows and Docker:** `docker compose up` and `scripts/run-m11-local-gates.ps1` were not executed because no Docker daemon or PowerShell was available. The database was provisioned with the same SQL files the container mounts. Run the PowerShell script on Windows and keep its JSON summary.
- **GitHub Actions:** the workflow was updated to mirror this sequence but has not run on GitHub.
- **Database outage behaviour** of the fail-closed rate limiter, load and concurrency testing, failover, and multi-host replicas were not tested.
- **Production cross-site cookies** (`SameSite=None; Secure` over HTTPS between separate domains) were not tested. Only same-site local was tested.
- **Accessibility:** only the auth form labels and the 390 px mobile overflow were checked. No full WCAG audit was done.
- **Migration runner:** there is no `schema_migrations` tracking table. All migrations re-run on every `db:migrate` (they are idempotent, as verified). There are no down-migrations, so recovery means restoring from backup.

## 7. Gate status (see `M11_FINAL_GATE_REGISTER.md`)
Evidence exists locally for G01–G08 and G10. G14 is partial. **G09 (email verification, password reset, MFA), G11 (monitoring and alerting), G12 (RPO/RTO and incident-response approval) and G13 (independent penetration test) remain blocking.** Telecom, payment and regulatory items are outside M11 and remain unconnected and unclaimed.
