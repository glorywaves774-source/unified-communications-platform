# Textora — Unified Communications Platform, Stage 12 (M11 Security & Performance), Candidate v19

Version 1.8.2. This release continues the supplied M1 Foundation and every later milestone. It retains the React/Vite portal, Express/TypeScript API, PostgreSQL and Redis Compose services.

> **Status: M11 remains OPEN – NOT APPROVED FOR PRODUCTION.** Candidate v13 is the first build that was actually installed, compiled, migrated, tested, built and backup/restore-drilled against a real PostgreSQL 16 database. That run found and fixed 13 defects. See `V13_VERIFICATION_REPORT.md` for exact evidence and the gates that remain open.
>
> **v19.2** renames the product **Textora** (site, app, page titles, emails, authenticator label, payment references `TXR…`).
>
> **v19.1** gave the platform a new look (ice white, deep teal, soft peach) with motion and depth (spatial UI), and switches movement off for people who prefer reduced motion.
>
> **v19** adds **virtual numbers**: customers rent landline/toll-free numbers, set opening hours and call handling (ring a phone, IVR, queue, voicemail), test calls and receive texts; the Platform Owner manages the number pool. See `V19_VIRTUAL_NUMBERS_REPORT.md`.
>
> **v18** turned the portal into a real application after sign-in (side menu, dashboard, one screen per area), fixes preview sign-up (no email service connected), and adds **two-way SMS** (keywords, STOP/START, inbox), a **USSD app builder** with phone simulator, and **payment collection** (invoices with instalments, payment links, QR codes, public pay page, SMS receipts) in test mode. See `V18_WORKSPACE_TWO_WAY_USSD_PAYMENTS_REPORT.md`.
>
> **v17** added the **Messaging Studio**: contact groups and CSV import, templates with merge fields and a segment counter, scheduled and repeating campaigns, birthday SMS, one-click unsubscribe links, campaign reports with CSV export, and a developer API with keys and OTP. 89/89 API tests, 30/30 studio browser checks. See `V17_MESSAGING_FEATURES_REPORT.md`.
>
> **v16** added in-platform monitoring (`/metrics`, JSON logs, alert rules, runbook) and the **compliance register** for the Platform Owner (NCA, DPC, carrier and payment approvals, tracked with evidence; nothing can be marked approved without it). Fonts are now served by the platform itself. 75/75 tests. See `V16_MONITORING_COMPLIANCE_REPORT.md`.
>
> **v15** adds a database-outage test (the platform fails safely and recovers by itself), concurrency and load tests (about 800 signed-in requests per second locally, 0 errors), and an accessibility audit with fixes (0 WCAG A/AA violations). 68/68 tests. See `V15_RESILIENCE_LOAD_A11Y_REPORT.md`.
>
> **v14** adds email verification, password reset and change, and two-step sign-in with an authenticator app and recovery codes (gate G09). It was verified with 61/61 automated tests and 18/18 Chrome checks. See `V14_ACCOUNT_SECURITY_REPORT.md`.

## M6 delivered
- Preserves M1–M5 authentication, tenancy, billing, SMS and voice infrastructure.
- Tenant-scoped voice broadcast campaigns with scheduling metadata and consent-safe target selection.
- Mock TTS provider and persisted audio asset abstraction.
- Campaign TTS generation, queueing, cancellation and attempt analytics foundation.
- Retry configuration without claiming a real worker or carrier execution layer.

## M4 delivered
- Preserves M1-M3 authentication, multi-tenancy and billing foundations.
- Tenant-scoped SMS provider registry with a local mock provider.
- Sender ID request, submission and Platform Owner review workflow.
- Contact creation and bulk import with consent/opt-out controls.
- SMS campaign creation and recipient selection.
- Message lifecycle tracking and provider message IDs.
- Delivery receipt persistence and campaign completion tracking.
- SMS permissions for tenant administrators, developers and analysts.
- Migration `004_sms_engine.sql`.

## M3 delivered
- Preserves M2 customer registration, organisation creation and tenant-administrator membership.
- Shared tenant wallet with ledger-backed balance.
- Balanced double-entry journal for funding and usage.
- Payment intents with idempotency and provider reconciliation.
- Pricing-plan assignment and approved tariff configuration.
- Atomic usage metering with insufficient-balance protection.
- Billing summary, wallet transactions, payments and usage APIs.
- Aurora billing dashboard.
- Email/password login and scrypt password hashing with per-user failed-login lockout.
- Short-lived signed access tokens and opaque rotating refresh tokens.
- Session revocation and logout.
- Organisation listing, creation and secure switching.
- Tenant-scoped role checks for Platform Owner, Tenant Administrator, Developer and Analyst.
- Tenant-scoped organisation and membership read endpoints.
- Audit events for registration, login, refresh, organisation creation and switching.
- PostgreSQL migration `002_auth_multitenancy.sql`.
- Portal sign-in and registration interface.
- Automated tests for password hashing and token primitives.


## M11 — Security and performance foundations
- Request correlation IDs returned as `X-Request-ID` and included in generic API errors.
- Exact-origin CORS allow-list via `CORS_ORIGINS` (comma-separated); credentials are enabled only for allowed origins.
- Helmet security headers, no-referrer policy and same-site cross-origin resource policy.
- Configurable JSON body limit (`JSON_BODY_LIMIT`, default `512kb`).
- Atomic PostgreSQL-backed shared API rate limit of 240 requests per IP per minute and shared login-attempt throttling. Counters are shared across API replicas using the same database; enforcement fails closed with HTTP 503 if the limiter store is unavailable. Migration `012_shared_rate_limits.sql` creates expiring buckets. Redis remains configured in Compose for future cache/queue workloads but is not yet the rate-limit store.
- Configurable PostgreSQL pool size and connection/query/statement timeouts.
- Migration `011_security_performance.sql`: security event records, security/audit permissions, tenant/session/usage query indexes and append-only audit-event trigger.
- `TRUST_PROXY` is opt-in and trusts one proxy hop only when explicitly enabled.

See `M11_IMPLEMENTATION_NOTES.md` and `M11_RELEASE_VERIFICATION.md` for production gates and unexecuted tests. Security hardening does not constitute an independent penetration test or production-readiness certification.

## M10 — Reseller and white-label foundation
- Reseller applications with Platform Owner approval and suspension/rejection controls.
- Tenant-isolated reseller customer portfolio and downstream organisation onboarding for existing registered users.
- Reseller-level service pricing rules with customer-specific scope support and a validation guard preventing customer prices below upstream cost.
- White-label brand name, HTTPS logo URL, support email and custom-domain metadata.
- Reseller portfolio summary, pricing-rule list and audit events.
- Migration `010_reseller_white_label.sql`.

### M10 API routes
- `GET /api/v1/reseller/profile` — reseller application and brand profile.
- `POST /api/v1/reseller/apply` — submit an application; status begins as pending.
- `POST /api/v1/admin/resellers/:tenantId/review` — Platform Owner approves, rejects or suspends an application.
- `GET/POST /api/v1/reseller/customers` — list or onboard a customer organisation; requires an active reseller account.
- `GET/POST /api/v1/reseller/pricing` — list or create reseller price rules in integer minor currency units.
- `PATCH /api/v1/reseller/branding` — save white-label metadata.
- `GET /api/v1/reseller/summary` — portfolio and rule counts.

### M10 limitations
Reseller price rules are configuration records and are not yet wired into the M3 usage-rating/deduction pipeline. Customer onboarding requires the owner to have an existing active platform user account. Wallet transfers, reseller invoices/statements, sub-reseller hierarchy, reseller API credentials, custom-domain verification/DNS/TLS activation and production white-label hostname routing remain launch work. Branding metadata does not itself white-label the running portal. No reseller revenue or margin figures are fabricated.

## Windows 11 setup
Requirements: Node.js 20+ (22 LTS recommended), npm 10+, Docker Desktop running.

```powershell
# 1. Extract the ZIP and open PowerShell in its root folder
# 2. Local environment file (the values are local-dev only and match the docker init scripts)
Copy-Item .env.example .env
#    Optional: set JWT_SECRET in .env to a long random value
# 3. Start PostgreSQL 16 and Redis. On FIRST start the container creates the
#    ucp_owner/ucp_runtime/ucp_backup_reader groups, pgcrypto and the dev logins.
docker compose up -d
# 4. Install the exact locked dependencies
npm ci
# 5. Migrate (as ucp_migrator), apply role grants (as admin), then run the
#    database security checks C1-C6 (as the restricted ucp_api login)
npm run db:setup
# 6. Verify
npm run typecheck
npm test
npm run build
# 7. Run the portal and API
npm run dev
```

Open http://localhost:5173. API health: http://localhost:4100/health and readiness: http://localhost:4100/ready.

**Verifying your email locally:** new accounts must verify their email address. No real email is sent in local development. The verification link (and any password-reset link) is printed in the `npm run dev` window, in the `[API]` lines that start with `[dev email outbox]`. Copy the `http://localhost:5173/?verify_email=...` link into your browser.

**Compliance register:** set `PLATFORM_OWNER_EMAIL` in `.env` to your email *before* registering that account. After you verify it, the *Regulatory readiness* panel appears for you only.

**Two-step sign-in:** after verifying, open *Account Security* in the portal → *Turn on two-step sign-in*, then scan the QR code with an authenticator app. Save the recovery codes.

One-command verification with a transcript and JSON summary: `powershell -ExecutionPolicy Bypass -File .\scripts\run-m11-local-gates.ps1` (evidence is written to `tests/m11-final-gate/local-evidence/`).

**If you used an earlier package:** the Postgres volume from an earlier package was created without the v13 init scripts. Run `docker compose down -v` once (this deletes local dev data) and then `docker compose up -d`, so the roles are created.

Troubleshooting:
- `password authentication failed for user "ucp_migrator"`: the container volume predates v13. See the note above.
- `npm test` fails with 503 or connection refused: start Docker Desktop and run `npm run db:setup` first. The API and integration tests need the database.
- Port 5432 already in use: stop any locally installed PostgreSQL service, or change the published port in `docker-compose.yml` and in all four URLs in `.env`.

## v14 account-security API routes
All POST routes need the CSRF header, as in v13.

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/v1/auth/email/verify` `{token}` | none | Verify an email address with the emailed link token |
| `POST /api/v1/auth/email/resend` | session (unverified allowed) | Send a new verification link (5 per hour) |
| `POST /api/v1/auth/password/forgot` `{email}` | none | Always returns 202 with the same message |
| `POST /api/v1/auth/password/reset` `{token,password}` | none | Set a new password; revokes all sessions |
| `POST /api/v1/auth/password/change` `{currentPassword,newPassword}` | session | Change password; revokes other sessions |
| `POST /api/v1/auth/login` | none | Returns `{mfaRequired:true,challengeToken}` (no cookies) when MFA is on |
| `POST /api/v1/auth/mfa/verify` `{challengeToken, code \| recoveryCode}` | none | Complete a two-step sign-in |
| `GET /api/v1/auth/mfa` | session | Status and recovery codes remaining |
| `POST /api/v1/auth/mfa/setup` `{password}` | session | Returns secret and `otpauth://` URI (pending) |
| `POST /api/v1/auth/mfa/enable` `{code}` | session | Activates MFA; returns 10 recovery codes once |
| `POST /api/v1/auth/mfa/disable` `{password, code \| recoveryCode}` | session | Turns MFA off |
| `POST /api/v1/auth/mfa/recovery-codes` `{code}` | session | Replaces the recovery codes |

## Platform Owner provisioning
Set `PLATFORM_OWNER_EMAIL` in `.env` before registering the designated platform owner account. The registration email must match exactly. Keep this value private and do not expose it in frontend configuration. This mechanism is intended for initial local bootstrap. A production deployment should use a controlled invitation/bootstrap procedure and additional audit approval.

## API routes
- `POST /api/v1/auth/register` body: `email`, `password`, `fullName`, `organisationName`
- `POST /api/v1/auth/login` body: `email`, `password`
- `POST /api/v1/auth/refresh` body: `refreshToken`
- `POST /api/v1/auth/logout` bearer access token
- `GET /api/v1/auth/me` bearer access token
- `GET /api/v1/organisations` bearer access token
- `POST /api/v1/organisations` body: `name`, bearer access token
- `POST /api/v1/organisations/:id/switch` bearer access token
- `GET /api/v1/tenant` requires `tenant:read`
- `GET /api/v1/tenant/members` requires `members:read`
- `POST /api/v1/tenant/members` requires `members:manage`, adds an already registered user
- `PATCH /api/v1/tenant/members/:userId` requires `members:manage`, changes tenant role or membership status
- `GET /api/v1/reports/access-check` requires `reports:read`
- `GET /api/v1/wallet` requires `wallet:read`
- `GET /api/v1/wallet/transactions` requires `wallet:read`
- `POST /api/v1/payments` requires `billing:manage` and an Idempotency-Key
- `POST /api/v1/payments/:id/reconcile` requires `billing:manage`
- `GET /api/v1/payments` requires `billing:read`
- `GET /api/v1/pricing` requires `pricing:read`
- `POST /api/v1/usage` requires `usage:manage`
- `GET /api/v1/usage` requires `usage:read`
- `GET /api/v1/billing/summary` requires `billing:read`
- `GET /api/v1/sms/providers` requires `sms:read`
- `GET/POST /api/v1/sms/sender-ids` requires sender ID permissions
- `POST /api/v1/sms/sender-ids/:id/submit` requires `sender_ids:manage`
- `POST /api/v1/admin/sms/sender-ids/:id/review` requires Platform Owner
- `GET/POST /api/v1/sms/contacts` requires SMS permissions
- `POST /api/v1/sms/contacts/import` requires `sms:manage`
- `GET/POST /api/v1/sms/campaigns` requires SMS permissions
- `POST /api/v1/sms/campaigns/:id/send` requires `sms:send`
- `GET /api/v1/sms/campaigns/:id/messages` requires `sms:read`
- `POST /api/v1/sms/messages/:id/mock-submit` requires `sms:send`
- `POST /api/v1/webhooks/sms/:providerCode` processes provider delivery receipts

## Security notes and limitations (current as of v13)
- Passwords use Node.js scrypt with per-password random salts. Password hashes are never returned by API routes.
- Access tokens are HMAC-SHA256 signed, expire after 15 minutes and travel only in HttpOnly cookies. Refresh tokens are random opaque values, stored only as SHA-256 hashes and rotated on use. Verified in a real browser (Chrome): no tokens are in localStorage, sessionStorage or `document.cookie`.
- Refresh-token reuse revokes the whole rotated session family, including the legitimate holder's current session. Logout revokes the session server-side, so a copied access cookie is rejected afterwards (verified).
- State-changing requests require a double-submit CSRF token and an allowed `Origin`.
- Login and API rate limits are stored in PostgreSQL and shared by all API replicas that use the same database. This was verified with two replicas. Redis is provisioned but is not the limiter backend.
- Tenant isolation is enforced twice. The API checks session-derived tenant context and permissions. PostgreSQL row-level security (RLS) applies to every `tenant_id` table and to the tenant child tables. Cross-tenant read, update, delete and insert are denied at the database layer for the `ucp_api` login (checks C1–C5).
- Limitation: RLS is ENABLED, not FORCED. `ucp_owner` and superusers bypass it. `users`, `tenants`, `tenant_memberships`, `auth_sessions` and `audit_events` are protected by the API layer only.
- `audit_events` is append-only. The runtime role lacks UPDATE, DELETE and TRUNCATE rights, and a trigger blocks those operations even for the owner (checks C6 and C7). A superuser can still disable triggers, so an independent immutable audit export is recommended.
- Backups must use the dedicated `ucp_backup` login, which has BYPASSRLS and read-only rights. The runtime role cannot produce a complete backup, by design.
- v14: email verification (required before the workspace unlocks), password reset and change (all sessions revoked; two-step sign-in is never bypassed), and TOTP two-step sign-in. Authenticator secrets are encrypted with `MFA_ENCRYPTION_KEY`. Recovery codes and link tokens are stored only as hashes. Production requires `EMAIL_TRANSPORT=smtp`, an https `APP_BASE_URL` and `MFA_ENCRYPTION_KEY`, and verification cannot be switched off.
- Still blocking for production: a real email provider (with SPF, DKIM and DMARC), an administrator MFA-reset procedure, external monitoring and alerting, and an independent penetration test.
- Platform Owner is provisioned by an environment allowlist during registration. Clear `PLATFORM_OWNER_EMAIL` after setup.
- No SMS aggregator, SIP carrier, live voice, TTS, payment gateway or live OTP provider is connected. All telecom paths are simulated or mock. No NCA or DPC approval is claimed.
- No telecom prices are invented. Usage billing refuses to charge when an approved tariff is absent or zero. A payment intent is not money received, and the wallet is credited only after reconciliation.

## Verification status
v14 (see `V14_ACCOUNT_SECURITY_REPORT.md`, `tests/v14-evidence/`) passed the same clean-room sequence with 16 migrations, 61/61 tests, 18/18 account-security Chrome checks, the backup drill and `npm audit` at 0 vulnerabilities. The v13 details follow.

Candidate v13 was verified on Linux with Node 22, npm 10 and PostgreSQL 16. The run used a clean copy of this package and a fresh database provisioned the same way as the docker container. Every documented command passed: `npm ci`, typecheck, `db:setup` (15 migrations, re-run safe, checks C1–C6), the C7 owner audit check, 27/27 automated tests (13 of them integration tests against PostgreSQL as the restricted role), the production build, `npm run dev`, an encrypted backup with isolated restore, and a 9/9 Chrome browser authentication test. Logs are in `tests/v13-evidence/`. The Windows PowerShell runner and the GitHub Actions workflow have not yet been executed on their target platforms.

## M9 IVR & Call Flows

Migration: `007_contact_centre_agent_workspace.sql, 008_omnichannel_customer_threads.sql`. The milestone adds tenant-scoped queues, agent presence, queue membership, interaction records, assignment, status/disposition updates, event history and operational summary. See `docs/M7_IMPLEMENTATION_NOTES.md` for endpoint permissions and scope.

The contact-centre workflow is a persisted application foundation only. It does not include a live ACD, SIP/media bridging, softphone, real-time event transport or carrier connectivity.


## M9 IVR & Call Flows

M9 adds tenant-scoped IVR flow records, editable draft definitions, immutable published versions, and execution traces. Supported node types are start, prompt, menu (DTMF), queue handoff, transfer, voicemail and hangup. Flow definitions are validated for unique node IDs and valid node references.

The simulation endpoint evaluates a published flow using supplied DTMF digits and records an execution trace. It is a deterministic application-level simulation only: it does not originate or receive a carrier call, play audio, connect a SIP trunk, transfer a live call or create a voicemail recording. Live media and provider execution remain future integration work.


### Browser authentication security

The web client uses credentialed same-origin/site API requests. Access and refresh tokens are stored only in HttpOnly cookies and are not exposed to JavaScript or localStorage. State-changing API calls require the CSRF token returned by `GET /api/v1/auth/csrf` in the `X-CSRF-Token` header. Configure `CORS_ORIGINS` to exact trusted frontend origins. In production, serve the frontend and API over HTTPS; cookies use `Secure` and default to `SameSite=None` for separately hosted frontend/API origins. Set `COOKIE_SAME_SITE=lax` only where the deployment topology is same-site.


## M11 tenant isolation (migrations 013 + 015)
Verified in v13: see checks C1–C5 in `tests/db/verify_security.sql`. Migration 015 makes tenant wallet provisioning work under RLS (without it, registration failed). Original candidate notes follow.
Migration `013_tenant_row_level_security.sql` enables PostgreSQL row-level security for tenant-keyed application tables. Authenticated API requests establish `app.tenant_id` and `app.is_platform_owner` using transaction-local settings. Apply migrations only in a disposable/staging database first. The current migration intentionally does not use `FORCE ROW LEVEL SECURITY`; therefore, table owners and superusers can bypass policies. Before production, configure a dedicated API database role that is neither a table owner nor a superuser, review tenant-provisioning triggers and bootstrap access, and pass cross-tenant read/write denial tests. This candidate is not production-approved.

## M11 database role separation

Use separate database identities for the running API and migrations. `DATABASE_URL` is the restricted API login; `DATABASE_MIGRATION_URL` is a separately controlled migration login able to `SET ROLE ucp_owner`. Follow `database/operations/bootstrap_roles.sql` before first migration and `database/operations/secure_roles.sql` after migrations. Never deploy the API using a superuser, table-owner, or migration credential.
