# M11 F04 – Audit protection and database privilege separation

## Implemented candidate changes

- Added migration `014_audit_immutability.sql`.
- Audit UPDATE and DELETE are rejected by a trigger; TRUNCATE is rejected by a statement-level trigger.
- Removed `ON DELETE SET NULL` foreign-key behaviour from audit actor/tenant references so deleting a user or tenant cannot mutate historical audit rows. UUID values remain as historical identifiers.
- Revoked audit mutation privileges from PUBLIC.
- Added `database/operations/secure_roles.sql` to create non-login owner/runtime privilege groups, transfer public-schema objects to the owner role, grant runtime CRUD where needed, and explicitly deny audit mutation privileges.
- API migrations now require `DATABASE_MIGRATION_URL` and issue `SET ROLE ucp_owner`; runtime `DATABASE_URL` is a separate identity.
- `.env.example` documents separate API and migration credentials.

## Required deployment sequence

1. As a database administrator, run `database/operations/bootstrap_roles.sql` before the first migration to create `ucp_owner` (NOLOGIN) and `ucp_runtime` (NOLOGIN, INHERIT), and grant the owner role schema-creation privileges for migrations.
2. Provision separate login identities through a secret manager: API login `ucp_api` as a member of `ucp_runtime`; migration login `ucp_migrator` as a member of `ucp_owner`. Do not reuse passwords or identities.
3. Configure `DATABASE_URL` with `ucp_api` and `DATABASE_MIGRATION_URL` with `ucp_migrator`.
4. Run migrations. The migration runner explicitly `SET ROLE ucp_owner` before applying them.
5. Run the full `database/operations/secure_roles.sql` as database administrator to transfer existing objects and apply runtime grants.
6. Restart API and verify `current_user` is the API login, `session_user` is the API login, and the API role is not a member of `ucp_owner`, superuser, table owner, or a role with DDL privileges.

## Important limitations

- This candidate cannot create cloud database users, rotate credentials, or apply grants to a live database from this source archive.
- `secure_roles.sql` is an administrator-run operational script; it has not been executed against PostgreSQL in this environment.
- PostgreSQL integration tests, role-bypass tests, trigger-disable tests, restore tests, and privileged-administrator tamper tests remain outstanding.
- A PostgreSQL superuser can always alter schema/disable triggers; use managed database controls, restricted DBA access, external immutable/WORM audit export, and alerting for stronger tamper evidence.
- This protects ordinary runtime access, not against a malicious database superuser.
