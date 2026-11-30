# M4 Release Verification — SMS Engine

## Release identity

- Release: Unified Communications Stage 05
- Milestone: M4 — SMS Engine
- Version: 0.5.0
- Runtime verification status: **Pending Windows/Docker dependency installation**

## Implemented and statically inspected

- `database/migrations/004_sms_engine.sql` is included.
- Migration runner includes M4 migration.
- Tenant-scoped contacts and consent state.
- Bulk contact import.
- Contact groups schema.
- SMS templates schema.
- Sender ID workflow with explicit approval states.
- Platform Owner sender-ID review endpoint.
- SMS provider registry with a local mock provider.
- Campaign creation and recipient selection.
- Opt-out contacts are excluded from campaign queueing.
- Message lifecycle and delivery receipt persistence.
- Provider message IDs and error codes.
- Tenant-scoped SMS permissions and API routes.
- Aurora portal SMS workspace.
- Audit events for sender-ID and campaign operations.

## Runtime acceptance tests

Run on Windows 11 with Docker Desktop, PostgreSQL and Redis available:

1. `npm install`
2. `docker compose up -d postgres redis`
3. `npm run db:migrate`
4. `npm run typecheck`
5. `npm test`
6. `npm run build`
7. Register/login and select an organisation.
8. Create and submit a sender ID.
9. As Platform Owner, review the sender ID and set it to `approved`.
10. Add opted-in and opted-out contacts.
11. Create and queue a campaign.
12. Confirm opted-out contacts are skipped.
13. Submit a queued message through the mock provider endpoint.
14. Confirm the message becomes `accepted`, not `delivered`.
15. Post a provider delivery receipt and confirm `delivered`.
16. Post a failed receipt and confirm `failed` plus error code.
17. Confirm campaign completion derives from persisted message states.
18. Attempt cross-tenant contact/campaign access and confirm denial.
19. Verify tenant-admin/developer/analyst permission boundaries.

## Verification limitation in this build environment

`npm install --no-audit --no-fund` was attempted but timed out before dependencies became available. Consequently no claim is made that runtime tests, database migrations, or production builds have passed in this environment.

## Production blockers

- Approved real SMS provider credentials and commercial agreement.
- Provider webhook authentication/signature validation.
- Ghana-specific sender ID and messaging compliance approval.
- Durable queue workers for production dispatch.
- Real provider delivery-receipt integration.
- Final provider tariff and wallet usage charging integration.
