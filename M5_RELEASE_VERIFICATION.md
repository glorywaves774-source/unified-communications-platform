# M5 Release Verification — Voice Infrastructure

## Scope

M5 establishes the voice infrastructure foundation without claiming live carrier connectivity. It adds provider adapters, SIP trunk configuration, SIP endpoints, inbound/outbound route definitions, call records and provider event handling.

## Implemented

- Voice provider registry with local mock provider.
- Tenant-scoped SIP trunk records.
- SIP endpoint records and extension uniqueness.
- Inbound/outbound route definitions.
- Voice call lifecycle records.
- Provider call identifiers and call events.
- Mock outbound test-call workflow.
- Provider webhook lifecycle updates.
- Voice RBAC permissions.
- Audit events for infrastructure and test-call actions.
- Migration `005_voice_infrastructure.sql`.

## Explicit non-claims

- No real SIP trunk is provisioned.
- No carrier interconnection is established.
- No real telephone call is placed by the mock provider.
- No virtual number is issued.
- No telecom tariff is invented.
- Application-level trunk activation does not mean carrier acceptance.

## Windows verification

1. Extract the release.
2. Copy `.env.example` to `.env`.
3. Start PostgreSQL/Redis with Docker Compose.
4. Run `npm install`.
5. Run `npm run db:migrate`.
6. Run `npm run typecheck`.
7. Run `npm test`.
8. Run `npm run build`.
9. Start with `npm run dev`.
10. Authenticate, create a tenant, create a mock trunk, create an endpoint, create a route and issue a mock test call.
11. Post provider webhook events for the returned `provider_call_id` and verify `ringing → answered → completed`.
12. Verify a tenant cannot access another tenant's trunks, endpoints, routes or calls.

## Acceptance criteria

- Tenant isolation is enforced server-side.
- Voice permissions are enforced server-side.
- Mock test calls never claim real carrier completion.
- Call state changes are persisted.
- Provider events are auditable.
- Existing M2 authentication and M4 SMS functionality remain intact.
