# M11 — Security and Performance

## Implemented in this release

- Added request correlation IDs and the `X-Request-ID` response header.
- Added configurable CORS origin allow-list (`CORS_ORIGINS`) with credentials enabled only for exact allowed origins.
- Kept Helmet security headers and tightened referrer and cross-origin resource policies.
- Reduced the default JSON request body limit to 512 KB; configurable with `JSON_BODY_LIMIT`.
- Added a per-IP API request burst limiter (240 requests per minute) with standard rate-limit response headers.
- Added database pool sizing, connection timeout, statement timeout and query timeout configuration.
- Added migration 011 with a security-events table, operational indexes, security/audit permissions and append-only audit-event trigger.
- Added generic error responses with request IDs; internal exception details are not returned to clients.
- Added `TRUST_PROXY` as an explicit opt-in for a single trusted reverse proxy.

## Important architecture boundary

The request limiter in this release is in-process and therefore only coordinates requests handled by one API process. It is a protective single-instance control, not a distributed rate limiter. Before running multiple API replicas, replace or front it with a shared Redis-backed limiter and configure trusted proxy hops deliberately. `REDIS_URL` being present does not mean Redis rate limiting is active.

The database indexes target frequently used tenant, session, payment, SMS, voice, conversation and audit lookups. Index creation and the audit immutability trigger must be exercised against a staging copy before production deployment. The trigger prevents ordinary UPDATE/DELETE operations by the application role; a database superuser can still alter schema or data.

## Required before public production

- Configure a strong unique `JWT_SECRET` (at least 32 characters) and all provider secrets through a secret manager.
- Set exact production `CORS_ORIGINS`; do not use wildcard origins with credentials.
- Enable TLS at the edge and set `TRUST_PROXY=true` only behind the intended trusted proxy topology.
- Add Redis-backed distributed rate limiting before horizontal scaling.
- Run PostgreSQL migrations and query-plan review on representative data; verify index write overhead and storage.
- Add automated tenant-isolation, abuse, concurrency, load and failover tests.
- Configure encrypted backups, restore drills, monitoring and alerting.
- Review database roles so application credentials cannot disable triggers or mutate audit history outside approved migrations.

## Not claimed

No independent penetration test, load test, failover drill, database migration execution or production deployment was performed in this build environment. No regulatory approval or live telecom-provider connectivity is implied.
