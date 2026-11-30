# M1 implementation notes

## Delivered
- Monorepo workspace structure for API and web portal.
- Responsive Aurora-inspired platform preview with SMS, voice, contact-centre and API service areas.
- API health, readiness-configuration and platform metadata endpoints.
- PostgreSQL foundation schema for tenants, users, memberships, roles, permissions and audit events.
- Docker Compose definitions for PostgreSQL 16 and Redis 7.
- Basic API tests and build/typecheck scripts.

## Deliberate limitations
- No login or session implementation yet.
- No tenant-scoped business endpoints yet.
- No wallet, billing, campaigns, call routing, SIP, provider adapter or payment integration yet.
- The `ready` endpoint reports whether environment variables exist; it does not perform a live database/Redis health check.
- The SQL migration is intended for a clean development database and is not a complete production migration-management framework.
- Default database credentials are for local development only and must be replaced before any shared or hosted environment.

## Next milestone (M2)
Implement secure authentication, email verification, MFA-ready flows, tenant onboarding, tenant membership enforcement, RBAC middleware, session lifecycle, rate limits and automated cross-tenant isolation tests.
