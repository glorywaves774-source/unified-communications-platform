# M11 F03 — Tenant isolation implementation notes

## Candidate implementation
- `apps/api/src/tenant-context.ts` stores authenticated tenant context in `AsyncLocalStorage`.
- `authMiddleware` establishes context only after validating the signed access cookie and active session/membership.
- `createApp` installs query wrappers on its PostgreSQL pool. Authenticated `pool.query` calls run in a short transaction with `SET LOCAL`-equivalent `set_config(..., true)` values. Explicit transactions set the same context immediately after `BEGIN`.
- `database/migrations/013_tenant_row_level_security.sql` enables RLS on tables with a `tenant_id` column (excluding bootstrap/identity/audit tables) and defines policies for tenant-owned child tables and reseller-owned records.
- A Vitest unit test checks async tenant-context isolation. It does not prove database RLS behaviour.

## Known limits / release blockers
1. RLS is enabled, not forced. PostgreSQL table owners and superusers bypass it. Production must use a dedicated API role that is neither a table owner nor a superuser; role creation/grants and migration-owner separation are still required.
2. `tenants`, `tenant_memberships`, `users`, role/permission tables, `auth_sessions`, and `audit_events` are excluded. Their access model needs explicit least-privilege review; they must not be assumed protected by migration 013.
3. Tenant provisioning invokes the wallet/pricing trigger in migration 003. Trigger behaviour under the intended non-owner API role and RLS needs an integration test and potentially a narrowly scoped SECURITY DEFINER function with a fixed safe search_path.
4. Platform-owner policy access is broad by design in this candidate and needs explicit review and negative/positive tests.
5. All direct tenant read/write paths, background jobs, scheduled tasks, and external workers must establish tenant context. No background worker integration is present in this candidate.
6. The environment lacks installed dependencies, PostgreSQL client/server, and Docker. Typecheck, unit tests, migration execution, and cross-tenant integration tests were not run.

## Required acceptance tests
- Tenant A cannot SELECT, UPDATE, DELETE, or INSERT rows scoped to Tenant B, including child tables.
- Tenant A cannot link a Tenant B contact to an A campaign/group/queue or otherwise create cross-tenant foreign-key relationships.
- Missing tenant context denies tenant-scoped access for the non-owner API role.
- Context does not leak across concurrent requests reusing pooled connections.
- Tenant provisioning succeeds under the non-owner runtime role without granting broad bypass privileges.
- Platform-owner access follows an explicit allow-list and is audited.
- Runtime role cannot `ALTER TABLE`, disable triggers, truncate protected audit records, or bypass RLS.
