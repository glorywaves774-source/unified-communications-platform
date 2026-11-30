# M11 Execution & Acceptance Test Pack — Candidate v10

Date: 2026-11-30  
Status: **TEST PLAN ONLY — NO EXECUTION CLAIMED**  
Release decision remains: **OPEN — NOT APPROVED FOR PRODUCTION**

This pack converts the M11 gate register into repeatable execution steps and evidence requirements. Run it in a disposable test environment first. Never run destructive tests against production data.

## 1. Test environment and safety

Required:
- A clean checkout of this exact candidate.
- Node.js and npm versions recorded (`node --version`, `npm --version`).
- Registry access to create the genuine npm lockfile.
- Docker Engine / Docker Compose and PostgreSQL 16 for database tests.
- Separate disposable databases for clean-install, upgrade, and restore tests.
- Separate database identities for owner/migrator and API runtime; never run the API as a superuser or table owner.
- Browser automation environment for cookie/CSRF/session tests.

Do not use real customer data, production secrets, or production endpoints. The compose credentials are development-only. Do not expose PostgreSQL or Redis ports publicly.

## 2. Evidence rules

For each test record: test ID, UTC timestamp, candidate commit/archive SHA-256, environment, command or request, expected result, actual result, pass/fail/block, and log location. Redact secrets, cookies, authorization headers, personal data, and database URLs before storing logs. A source inspection or syntax check is not a runtime pass.

## 3. Dependency and application gates

From the repository root, in a registry-connected environment:

```bash
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
# Confirm package-lock.json exists and is committed.
npm ci
npm run typecheck
npm test
npm run build
```

Acceptance:
- A real npm-generated `package-lock.json` is present and committed.
- `npm ci` succeeds from a clean checkout without modifying the lockfile.
- Type checks, all tests, and both production builds exit 0.
- CI repeats these steps from a clean runner and retains logs.

If lockfile generation or install fails, record the full sanitized npm error and stop dependent application tests. Do not hand-write or fabricate a lockfile.

## 4. Database migration and role gates

1. Start disposable PostgreSQL 16. The included `docker-compose.yml` is for local development only; replace its sample credentials for any shared test environment.
2. Create a clean database and a separate upgrade database populated from the prior supported schema/version.
3. As a database administrator, execute `database/operations/bootstrap_roles.sql` after reviewing it. Provision distinct login credentials for migration and runtime identities using a secret manager.
4. Configure `DATABASE_MIGRATION_URL` for the migrator and `DATABASE_URL` for the runtime. Run `npm run db:migrate` against the clean database.
5. Repeat the migration path against the upgrade database and retain migration output and schema version evidence.
6. Execute `database/operations/secure_roles.sql` as the designated administrator after migrations, then inspect grants and ownership.

Acceptance:
- Migrations 001–014 apply successfully to a clean database and supported upgrade database.
- Migration ledger is complete and each migration is applied exactly once.
- Runtime identity is not superuser, does not own protected tables, has no schema DDL privileges, and cannot assume the owner role.
- Migrator identity is separate from runtime and is not used by the running API.
- Audit runtime role cannot UPDATE, DELETE, or TRUNCATE audit rows; privileged-administrator limitations are documented.

Do not assume the SQL is correct merely because it parses in source. Execute it on PostgreSQL and inspect effective privileges (`\du`, `\dp`, ownership queries) before passing this gate.

## 5. Tenant isolation / RLS test matrix

Create at least two tenants (A and B), users/memberships in each, and representative parent and child records for every tenant-scoped table. Execute requests and direct SQL using the actual restricted runtime identity and the same pooled connections used by the application.

| Test | Action | Expected result |
|---|---|---|
| RLS-01 | Tenant A reads its own records | Allowed |
| RLS-02 | Tenant A attempts to read Tenant B records by ID/list/filter | No Tenant B data returned |
| RLS-03 | Tenant A attempts insert with Tenant B tenant identifier | Rejected or safely scoped to A, according to policy |
| RLS-04 | Tenant A attempts update/delete of Tenant B record | No cross-tenant mutation |
| RLS-05 | Child row references a parent belonging to Tenant B | Rejected / inaccessible |
| RLS-06 | Reuse pooled connection A then B, and B then A | No tenant context leaks between requests |
| RLS-07 | Missing tenant context | Denied for tenant-protected tables |
| RLS-08 | Runtime role attempts `SET ROLE` owner / DDL | Permission denied |

Inventory every table with `tenant_id` and every child table protected through a parent relationship. Add each table to the execution record; this matrix is not complete until every applicable table is covered. The current policies are not FORCE RLS, so owner/superuser bypass must be prevented operationally and explicitly tested against the actual runtime role.

## 6. Authentication, browser and session gates

Run in a browser against the test API with HTTPS-like secure cookie configuration where applicable.

| Test | Action | Expected result |
|---|---|---|
| AUTH-01 | Successful login | Access/refresh credentials are HttpOnly cookies; no tokens in JSON/localStorage |
| AUTH-02 | Inspect cookie flags | Secure in production config; HttpOnly on access/refresh; appropriate SameSite and Path |
| AUTH-03 | Refresh session | Rotation/refresh succeeds once; replayed/invalid refresh is rejected |
| AUTH-04 | Logout | Session is invalidated and cookies cleared |
| AUTH-05 | Mutating request without CSRF token | Rejected |
| AUTH-06 | Mutating request with mismatched CSRF token | Rejected |
| AUTH-07 | Cross-origin request from untrusted origin | Rejected |
| AUTH-08 | User A revokes User B session by identifier | Rejected / no effect |
| AUTH-09 | Expired or revoked session | API returns unauthenticated response |
| AUTH-10 | Caller supplies request ID | Server-generated request ID remains authoritative; caller value is not trusted as canonical |

Record browser, version, network traces with secrets redacted, and server logs. Verify that no token appears in browser storage, URLs, logs, analytics, or error messages.

## 7. Shared rate limiting gates

- Run the same protected action from two independent API instances configured against the same PostgreSQL database.
- Confirm requests across both instances share one counter/window.
- Confirm counter expiry/reset matches configured policy.
- Simulate PostgreSQL unavailability and confirm the limiter fails closed as designed; document health/readiness behaviour.
- Confirm tenant/user/IP keys cannot be manipulated to bypass limits and forwarded IP headers are trusted only from configured proxies.

Acceptance: observed counts and HTTP status responses match configured limits across replicas, and outage behaviour is safe and documented.

## 8. Backup and disaster recovery gates

Use a disposable database containing synthetic records.

1. Configure a dedicated backup encryption recipient/key outside the database host.
2. Run `scripts/backup-encrypted.sh` and verify output permissions, encrypted artifact, and checksum.
3. Restore into a new isolated database using `scripts/restore-drill.sh`.
4. Verify schema version, representative row counts, referential integrity, tenant boundaries, and application startup/smoke tests.
5. Measure actual backup and restore duration; record achieved RPO/RTO against formally approved targets.
6. Repeat after a failed/interrupted backup scenario and confirm partial files are not treated as valid backups.

Acceptance: restore succeeds from the encrypted artifact without access to the original database; checksum/integrity checks pass; measured RPO/RTO meet approved targets. A script syntax pass is not a backup/restore pass.

## 9. Operational, security and performance gates

- Configure external uptime/health monitoring and a real alert destination; trigger a controlled test alert and confirm receipt.
- Test log redaction for passwords, cookies, bearer tokens, refresh tokens, and personal data.
- Test incident escalation, account/session revocation, backup access, and customer notification workflow using a tabletop exercise.
- Run independent penetration testing; remediate all critical/high findings and retest.
- Run load/concurrency tests for login, API reads/writes, shared rate limiting, and tenant isolation. Include multi-instance and database failover scenarios.
- Complete responsive browser, keyboard accessibility, and supported-browser smoke tests.
- Email verification, password reset, and MFA are currently recorded as not implemented. They remain release blockers unless the accountable security/business owners approve a documented risk exception and compensating controls.

## 10. Sign-off

M11 may close only when every blocking gate has evidence and the accountable owners sign:

| Role | Name | Decision | Date | Evidence/reference |
|---|---|---|---|---|
| Engineering lead |  | Pending |  |  |
| Database/platform owner |  | Pending |  |  |
| Security reviewer |  | Pending |  |  |
| Operations/DR owner |  | Pending |  |  |
| Business/product owner |  | Pending |  |  |

**No sign-off is implied by this template.** M12 commercial planning may proceed separately, but production onboarding and processing real customer data remain blocked until M11 is formally approved.
