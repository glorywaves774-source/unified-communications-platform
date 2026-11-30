# M11 remediation candidate changelog

- Generate server-owned request IDs; retain valid incoming correlation values separately.
- Add regression coverage for request ID non-reflection.
- Correct stale API version expectation in the foundation test.
- Replace per-process API request buckets with atomic PostgreSQL-backed shared rate-limit buckets.
- Replace per-process login attempt counters with shared PostgreSQL-backed counters keyed by a SHA-256 digest of IP and normalised email.
- Fail closed with HTTP 503 when the shared rate-limit store cannot enforce the control.
- Add migration `012_shared_rate_limits.sql` and register it in the migration runner.
- Preserve existing application modules and earlier migrations.


### F02 – cookie authentication candidate
- Replaced browser bearer-token persistence with HttpOnly access/refresh cookies.
- Added CSRF bootstrap endpoint, double-submit validation, and Origin allow-list checks for unsafe API methods.
- Updated frontend requests to send cookies, bootstrap CSRF protection, and attempt refresh after an expired access session.
- Removed bearer-token acceptance from API authentication middleware.
- Added CSRF regression coverage and documented cookie configuration.


### F03 – tenant isolation candidate
- Added AsyncLocalStorage-backed request tenant context after successful authentication.
- Added transaction-local `app.tenant_id` and `app.is_platform_owner` settings to pooled queries and explicit API transactions, preventing context leakage between pooled requests.
- Added migration `013_tenant_row_level_security.sql` with RLS policies for tenant-keyed tables and parent-scoped policies for tenant-owned child records and reseller data.
- Registered migration 013.
- Important: RLS is enabled but not forced; a table-owner/superuser runtime connection can bypass it. Dedicated non-owner API role, tenant-provisioning trigger review, and PostgreSQL cross-tenant tests are required before production use. Identity/bootstrap and audit tables remain excluded from this candidate's policy set.
- Corrected the migration runner to execute BEGIN, migration SQL, and COMMIT/ROLLBACK on the same checked-out PostgreSQL client.


## Candidate v5 – F04
- Added migration 014 for audit append-only enforcement including TRUNCATE.
- Added secure_roles.sql for non-login object-owner/runtime roles, ownership transfer, and audit mutation revocation.
- Migration runner now requires DATABASE_MIGRATION_URL and SET ROLE ucp_owner.
- Added F04 deployment and verification notes.

## Candidate v6 – F06 reproducible dependency installation safeguards

- Inspected root and workspace npm manifests; confirmed npm workspaces and semver ranges.
- Confirmed no package lockfile exists in candidate v5.
- Attempted lockfile generation with npm; the registry operation timed out in this environment.
- Added a guarded lockfile-generation script and CI workflow requiring `npm ci` plus typecheck, API tests and build.
- Added `M11_F06_LOCKFILE_STATUS.md` documenting the blocker and completion steps.
- F06 is **not closed**: no authentic package-lock.json could be generated or tested here.

## F07 – Operational security candidate
- Added authenticated session inventory and user-scoped session revocation endpoints.
- Added readiness monitoring, age-encrypted PostgreSQL backup, and isolated restore-drill scripts.
- Added F07 operational security runbook documenting controls still absent or requiring external configuration.

## Candidate v8 — 2026-11-30
- Completed a cross-cutting static review of F01–F07 and documented explicit M11 exit gates.
- Hardened backup file creation permissions with `umask 077`.
- Added SHA-256 sidecar verification before restore-drill decryption/restoration.
- Replaced predictable readiness-check temporary path with `mktemp` and automatic cleanup.
- Shell syntax checks passed; database, application, browser, dependency, and operational end-to-end verification remain pending.

## Candidate v10 — M11 execution and acceptance test pack (2026-11-30)
- Added a detailed execution plan covering dependency reproducibility, PostgreSQL migrations and roles, tenant RLS, cookie authentication/CSRF, shared rate limiting, encrypted backup/restore, monitoring, penetration testing, load/failover and sign-off.
- Added command quick reference and evidence folder guidance.
- Documentation only: no database, browser, application, penetration, load, or recovery test was executed as part of this documentation update.
- M11 remains OPEN and NOT APPROVED FOR PRODUCTION.

## Candidate v11 – 2026-11-30
- Added a Windows PowerShell runner for G01-G03 (real lockfile generation, clean npm ci, typecheck, tests, production build) with transcript evidence and fail-fast behavior.
- Recorded the current execution attempt: registry-backed lockfile generation did not complete within the available 90-second window; Docker and psql are unavailable in this workspace. No application gates are marked passed.

## Candidate v12 – Local execution runner hardening
- Added npm registry connectivity check before lockfile generation.
- Added bounded npm fetch retries/timeouts without changing global npm configuration.
- Added npm workspace lockfile structure validation before `npm ci`.
- Added machine-readable JSON gate summary alongside the PowerShell transcript.
- Clarified that local G01-G03 success does not establish database, security, DR, or production readiness.
- No runtime application tests were run during package preparation; M11 remains open.
