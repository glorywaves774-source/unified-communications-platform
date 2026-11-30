# M2 implementation notes

## Architecture preserved
The M1 npm workspaces, Vite/React frontend, Express/TypeScript API, PostgreSQL and Redis Compose configuration remain in place.

## Database
Migration 002 adds case-insensitive email uniqueness, platform-owner flag, failed-login counters, lockout timestamp, refresh-token session records and baseline permission grants. The existing tenant, user, role, membership and audit tables are reused.

## Authentication
Passwords are hashed with Node.js scrypt. Access tokens are signed HS256 tokens with a 15-minute expiry. Refresh tokens are cryptographically random opaque values. Only SHA-256 refresh-token hashes are stored. Refresh rotates to a new session and revokes the old session.

## Multi-tenancy
A session holds its active tenant. Auth middleware looks up the user, session, tenant membership, role and permissions from PostgreSQL. Organisation switching verifies membership before issuing a new session. Tenant endpoints use the authenticated session tenant, not a tenant ID supplied by the caller.

## RBAC
- Platform Owner: global bypass controlled by `is_platform_owner`.
- Tenant Administrator: tenant, membership, communications, reports and developer permissions.
- Developer: tenant read, communications and developer integration permissions.
- Analyst: tenant read, communications read and reports read.

## Follow-up hardening
Email verification, MFA, password reset, secure cookie refresh, CSRF review, invitation workflows, Redis-backed distributed rate limits, PostgreSQL row-level security and penetration testing remain launch requirements.
