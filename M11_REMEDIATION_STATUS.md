# M11 Remediation Status — 2026-11-30

## Changes applied in this candidate
- F05: API request IDs are server-generated; caller-provided values are retained separately and never reflected as the server request ID.
- F01: Replaced process-local API and login throttling with atomic PostgreSQL-backed counters shared by API replicas using the same database. The limiter fails closed if the database cannot enforce the control. Migration `012_shared_rate_limits.sql` is registered in the migration runner.

## Remaining blocking work
- F03: Added transaction-local tenant context propagation, registered migration `013_tenant_row_level_security.sql`, enabled RLS policies for tenant-keyed tables, and added parent-scoped policies for tenant child tables. This is still a candidate: runtime-role ownership/bypass, platform-owner access, tenant provisioning triggers, and cross-tenant negative tests require PostgreSQL integration verification before enforcement is production-approved.
- F04: Least-privilege runtime database role separation and privileged audit protection are not verified.
- F06: Package lockfile remains absent. Previous offline lockfile generation failed because npm cache metadata was unavailable; online install attempt timed out. No fabricated lockfile is included.
- F07: MFA/recovery, monitoring, encrypted backup/restore drills and external operational controls remain outstanding.

## Verification status
- Source edits, migrations 012–013 registration, and single-client migration transaction handling completed. F03 RLS is enabled (not FORCE-enabled) so table owners can bypass it; production must use a dedicated non-owner, non-superuser API role before RLS provides the intended isolation. Audit events and identity/bootstrap tables are deliberately excluded pending their separate privilege and lifecycle design.
- ZIP integrity can be verified locally.
- Automated tests/build and PostgreSQL migration execution have not been run in this environment.
- Load, penetration, browser-session and disaster-recovery tests remain pending.

This remains a remediation candidate, not a production release. Apply migrations 012 and 013 before running the API in a controlled test environment. Do not treat migration 013 as production approval. Do not deploy to production until all acceptance gates pass.


## F02 – browser authentication remediation candidate (v3)

- API access and refresh credentials are now issued as HttpOnly cookies, not JSON response fields.
- Browser API calls use credentialed requests and no longer persist bearer tokens in localStorage.
- API authentication reads the HttpOnly access cookie; bearer-header authentication has been removed.
- A double-submit CSRF token is issued separately and required for state-changing API requests; configured request origins are checked.
- Login, registration, refresh, logout, and organisation switching were adapted to cookie sessions.
- Cookie SameSite behaviour is configurable; production cookies require HTTPS Secure attributes.
- This remains an unverified candidate: run API/web typechecks, integration tests, browser session/refresh tests, cross-origin deployment tests, and security testing before approval.


## F04 – audit protection (candidate)
- Added migration 014 to reject audit UPDATE/DELETE/TRUNCATE and preserve historical actor/tenant UUIDs without ON DELETE mutation.
- Added administrator-run role separation script and distinct migration/runtime database URL requirements.
- PostgreSQL execution and privilege-bypass verification remain pending; not production-approved.

## F06 update

F06 remains **OPEN / BLOCKED**. A reproducible lockfile generation script and CI enforcement workflow have been added, but package-lock.json could not be generated because npm registry access timed out. Do not use `npm install` as a substitute for `npm ci` in a claimed verified production build. Complete lockfile generation and clean-install CI in a registry-connected environment.

### F07 – Operational security (candidate, not production-verified)
- Added session inventory/revocation endpoints scoped to the authenticated user.
- Added encrypted backup, isolated restore-drill and readiness-check scripts plus operational runbook.
- Email verification, password reset, MFA, monitoring/alert routing, backup scheduling/retention, restore execution and incident drills remain incomplete or externally configured. See `M11_F07_OPERATIONAL_SECURITY.md`.

## Candidate v9 final-gate update (2026-11-30)

- Consolidated the M11 acceptance criteria and exact verification limitations in `M11_FINAL_GATE_REGISTER.md`.
- Corrected stale release-verification wording: shared rate limiting is PostgreSQL-backed, not Redis-backed.
- Current review environment reported Node.js v22.16.0/npm 10.9.2; Docker and psql were unavailable.
- Shell syntax validation passed for all four operational scripts.
- A fresh lockfile generation attempt timed out after 60 seconds; `package-lock.json` remains absent. No dependency installation, build, typecheck, application tests, PostgreSQL tests, browser tests, load tests, penetration test, or restore drill is claimed.
- M11 remains OPEN and NOT VERIFIED FOR PRODUCTION. See `M11_FINAL_GATE_REGISTER.md`.
