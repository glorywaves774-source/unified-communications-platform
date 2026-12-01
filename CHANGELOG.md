# Changelog

## 0.8.0 — M7 Contact Centre & Agent Workspace
- Added tenant-scoped contact-centre queues with channel and routing-strategy configuration.
- Added agent registration, presence states and concurrency metadata.
- Added queue-to-agent membership records.
- Added multi-channel interaction records, priority, assignment, status transitions, dispositions and notes.
- Added interaction event history and operational summary endpoint.
- Added role-based permissions for agents, supervisors and contact-centre administrators.
- Added Contact Centre & Agent Workspace portal panel.
- Kept call execution and channel connectivity separate: these workflows do not originate or receive live carrier calls.


## 0.4.0 — M3 Wallet & Billing

- Added shared tenant wallet and customer prepaid balance.
- Added balanced double-entry journal with immutable journal entries and lines.
- Added payment intents with idempotency protection.
- Added provider reconciliation workflow; pending payments are not credited until reconciliation succeeds.
- Added refund data model for controlled future refund processing.
- Added pricing-plan and tariff data model without inventing telecom prices.
- Added usage metering and atomic wallet deductions.
- Added insufficient-balance protection and negative-wallet prevention.
- Added billing summary, wallet transaction, payment and usage APIs.
- Added tenant-scoped wallet/billing permissions.
- Added Aurora billing dashboard to the existing portal.
- Preserved M2 authentication, organisation switching and tenant isolation.

## 0.3.0 — M2 Authentication

- Customer registration, login, secure sessions, organisations and tenant-scoped RBAC.

## 0.5.0 — M4 SMS Engine
- Added tenant-scoped contacts, contact groups and consent tracking.
- Added sender ID submission workflow.
- Added SMS campaigns and message lifecycle tracking.
- Added provider registry and local mock provider.
- Added delivery receipt/webhook processing.
- Added SMS permissions and audit coverage.
- No live carrier connectivity is claimed.


## M8 — Omnichannel Customer Threads (v0.9.0)
- Added tenant-scoped customer profiles and channel identities.
- Added unified conversations, message history, status/priority/assignment updates and audit events.
- Added omnichannel summary and portal inbox/customer workflows.
- Added permission codes and migration `008_omnichannel_customer_threads.sql`.
- Replies are recorded locally; provider submission and delivery receipts are not enabled.


## M9 — IVR & Call Flows (v1.0.0)

- Added tenant-scoped IVR flows with draft definitions and immutable published versions.
- Added validation for node types, unique identifiers, start node and graph references.
- Added DTMF menu routing and deterministic simulation with persisted execution traces.
- Added queue, transfer, voicemail and hang-up action nodes as workflow handoff foundations.
- Added IVR permissions, audit events and portal flow library/simulator panel.
- No live carrier media, SIP execution, audio playback or real call transfer is claimed.


## M10 — Reseller and white-label (Stage 11, v1.1.0)
- Added reseller application lifecycle and Platform Owner review controls.
- Added reseller customer tenant onboarding for existing registered users, with tenant-isolated linkage.
- Added service price-rule configuration with integer minor-unit validation and cost-floor enforcement.
- Added white-label brand metadata and custom-domain fields with explicit verification/activation limitations.
- Added reseller summary, permissions, audit events and migration `010_reseller_white_label.sql`.
- Price rules are not yet connected to live usage rating; wallet transfers, sub-reseller hierarchy and invoices/statements remain outstanding.

## M11 — Security and Performance (v1.2.0)

- Added request IDs, configurable exact-origin CORS allow-list, bounded JSON bodies and API burst limits.
- Added configurable PostgreSQL pool and query timeouts.
- Added security-event storage, security/audit permissions, append-only audit protection and tenant-oriented query indexes.
- Added M11 implementation notes and release verification with explicit outstanding production gates.

## M11 Candidate v13 — Verified execution (v1.2.1)

First candidate executed end-to-end against PostgreSQL 16. See `V13_VERIFICATION_REPORT.md`.

### Fixed
- Build: `@types/express` pinned to v4 to match Express 4; `writeAudit` accepts `Pool | PoolClient`; `asyncRoute` passes `next` (previously the shared rate limiter would have returned 503 for every API request); tenant-context typing.
- Migrations: `pgcrypto` now installed by the administrator in `bootstrap_roles.sql` (migration 001 failed); migration 003 `ON CONFLICT` now matches its partial unique index (migration 003 failed).
- Tenant context: `pool.connect(callback)` passthrough (every unscoped query hung); pooled clients are restored on release so tenant context cannot leak to the next request.
- New migration `015_tenant_provisioning_security_definer.sql`: wallet provisioning works under RLS (registration/organisation creation returned 500).
- Backups: dedicated read-only `ucp_backup_reader` group / `ucp_backup` BYPASSRLS login; checksum files use relative names.
- Local setup: docker init mounts `bootstrap_roles.sql` and `database/dev-init/02-dev-logins.sql`; root `.env` is loaded by the API, migrations, Vitest and Vite; new `npm run db:harden`, `db:verify`, `db:setup` (no psql needed on Windows).
- Portal: accessible auth form labels, organisation role shown, duplicate status message removed, health check uses `VITE_API_URL`.
- Stale CSRF test corrected.

### Added
- Committed `package-lock.json` (lockfile v3).
- 13 PostgreSQL integration tests (auth lifecycle, refresh reuse, logout, CSRF/origin, tenant isolation, organisation switching, RBAC, session ownership, payment idempotency, two-replica rate limiting).
- `tests/db/verify_security.sql` (C1–C6) and `tests/db/verify_audit_owner.sql` (C7).
- `tests/dr/run-local-drill.sh` encrypted backup/restore drill with tamper, row-count, security and login checks.
- `tests/browser/auth_flow.py` Chrome/Playwright authentication and mobile-overflow test.
- CI workflow provisions PostgreSQL and runs the full sequence (not yet run on GitHub).
- Windows runner updated for docker, committed lockfile and `db:setup` (not yet run on Windows).
- Evidence logs and screenshots in `tests/v13-evidence/`.

## M11 Candidate v14 — Account security / G09 (v1.3.0)

See `V14_ACCOUNT_SECURITY_REPORT.md`.

### Added
- Email verification with single-use 24-hour links; unverified accounts limited to verification routes (`403 email_verification_required`); resend with rate limit.
- Password reset (30-minute single-use links, no account enumeration, per-address and per-IP limits, all sessions revoked, MFA never bypassed) and authenticated password change.
- TOTP two-step sign-in (RFC 6238): QR/manual enrolment, 5-minute single-use login challenge with 5-attempt lock, replay protection, AES-256-GCM encrypted secrets, 10 hashed single-use recovery codes, regenerate and disable flows, notification emails, audit events.
- Email adapter: `outbox` (local/tests; console in development) and `smtp` (nodemailer); production refuses `outbox` and validates email/MFA/HTTPS settings.
- Migration `016_account_security.sql`.
- Portal: verify-email banner, verification and reset links, forgot-password, MFA challenge with recovery-code option, Account Security panel (enable/disable MFA, QR, recovery codes download, change password); referrer policy; tokens removed from the URL.
- Tests: `account-crypto.test.ts` (RFC 6238 vectors), `account-security.db.test.ts` (18), `email-smtp.test.ts` (local SMTP server), `tests/browser/account_security_flow.py` (18 Chrome checks).

### Changed
- Login returns `{ mfaRequired, challengeToken }` without cookies when MFA is on; `/api/v1/auth/mfa/verify` completes sign-in.
- Registration response includes `verificationEmailSent`; `user` objects include `emailVerified` and `mfaEnabled`.
- Vitest 2 → 5; nodemailer 10. `npm audit`: 0 vulnerabilities.
- Backup drill seeds a verified user.

## M11 Candidate v15 — Resilience, load and accessibility (v1.4.0)

See `V15_RESILIENCE_LOAD_A11Y_REPORT.md`.

### Added
- `db-outage.db.test.ts` (database cut and restore via TCP relay), `concurrency.db.test.ts` (limiter atomicity, payment idempotency, single-use links), `tests/load/run-load.mjs` (autocannon), `tests/browser/a11y_audit.py` (axe-core WCAG 2.x A/AA + keyboard-only sign-in).
- `API_RATE_LIMIT_PER_MINUTE` (default 240).
- Online-preview support: `WEB_DIST_DIR` single-origin hosting, `PORT`, `COOKIE_SECURE`, `render-start` boot script, `docs/ONLINE_PREVIEW.md`.

### Fixed
- A valid session whose database check fails now gets 503 (retry) instead of 401 (signed out).
- 33 form labels linked to their fields; 4 unnamed drop-downs now named (axe critical violations → 0).
- Panel text areas and drop-downs use the dark theme.
- `secure_roles.sql` skips extension-owned functions (required on managed databases such as Render).
- `.env.example` quotes `BRAND_NAME`.

## M11 Candidate v16 — Monitoring and compliance register (v1.5.0)

See `V16_MONITORING_COMPLIANCE_REPORT.md`.

### Added
- `GET /metrics` (Prometheus text, `METRICS_TOKEN` required), JSON request logs (`LOG_REQUESTS`), `ops/monitoring/alert-rules.yml`, `docs/MONITORING.md`, backup heartbeat (`BACKUP_HEARTBEAT_URL`).
- Compliance register: migration `017_compliance_register.sql` (nine seeded requirements, approval constraints and evidence trigger), `/api/v1/admin/compliance*` endpoints (Platform Owner only, audited), portal Compliance panel.
- Tests: `metrics.test.ts`, `compliance.db.test.ts`, `tests/browser/compliance_flow.py`.

### Changed / fixed
- Fonts bundled with the portal (@fontsource) instead of Google Fonts; fallback font stacks everywhere.
- Compliance UI message persistence and list alignment.
- Tests clean up the compliance records they create.

## M11 Candidate v17 — Messaging Studio (v1.6.0)
- Contact groups, CSV/Excel import with Ghana number normalisation, first/last name and date of birth.
- Templates with merge fields (`{first_name}`, `{custom.x}` …), live preview and GSM-7/Unicode segment counter.
- Personalised campaigns to groups; scheduled and repeating campaigns (daily/weekly/2-weekly/monthly) with cancel.
- Birthday automation (once per contact per day, 29 Feb handled).
- Signed one-click unsubscribe links and a public unsubscribe page.
- Campaign reports and CSV export (formula-injection safe).
- Developer API keys (hashed, scoped, revocable), developer SMS API and OTP API.
- Background scheduler, dispatcher and birthday workers (SKIP LOCKED; `MESSAGING_WORKERS=false` to disable).
- Migration `018_messaging_features.sql` with RLS on all new tables; C1–C6 pass.
- 89 API tests, 30 browser checks for the studio, 0 axe violations. See `V17_MESSAGING_FEATURES_REPORT.md`.

## M11 Candidate v18 — Workspace app, two-way SMS, USSD, payments (v1.7.0)
- Signed-in users now land in an application (side menu, dashboard, one screen per area) instead of the marketing page.
- Preview sign-up fixed: `/api/v1/auth/config` + `REQUIRE_EMAIL_VERIFICATION=false` on the preview only (refused in production), with a preview banner.
- Two-way SMS: short codes/numbers, keywords (auto-reply, join group, inbox), automatic STOP/START, inbox with replies, simulator.
- Programmable USSD: visual screen builder, validation, phone simulator, publish/pause, payment screens.
- Payment collection: invoices with instalments, payment links, QR codes, public pay page, SMS receipts, insights (test mode until a licensed partner is connected).
- Provider webhooks require `PROVIDER_WEBHOOK_SECRET`. Migration 019 with RLS; new compliance item BOG-PAYMENT-COLLECTION.
- 107 API tests; browser suites 35 + 30 + 18 + 11 + 9; 0 axe violations. See `V18_WORKSPACE_TWO_WAY_USSD_PAYMENTS_REPORT.md`.

## M11 Candidate v19 — Virtual numbers (v1.8.0)
- Customers: find and rent numbers (landline, toll-free, mobile range), opening hours, call handling (forward, IVR, queue, voicemail, announcement), test calls, call log, texts to the inbox, release with confirmation.
- Platform Owner: number pool (bulk add with source and prices, rented/resting/retired), 30-day rest after release.
- Monthly wallet renewals with suspension and release after 7 days; carrier webhooks for incoming calls and call status.
- Migration 020 (RLS), compliance item NCA-NUMBER-ASSIGNMENT; preview TEST numbers via PREVIEW_TEST_NUMBERS.
- 117 API tests; numbers browser suite 15/15; 0 axe violations. See `V19_VIRTUAL_NUMBERS_REPORT.md`.

## M11 Candidate v19.1 — New look, motion and spatial UI (v1.8.1)
- Colour palette changed to ice white (backgrounds), deep teal (text, buttons, navigation) and soft peach (highlights, active states, notices); light theme throughout, contrast-checked.
- Motion: hero entrance, turning orbit, floating nodes, scroll-reveal sections, sliding screen changes, cascading dashboard tiles, animated charts, button feedback, payment success tick.
- Spatial UI: layered frosted-glass panels with depth shadows, cards that tilt towards the pointer, parallax orbit, floating side menu and top bar, drifting ambient light.
- Respects "reduce motion" (WCAG 2.3.3): all movement off, all content shown. Fixed 10px sideways scroll on phones.
- Browser tests wait for entrance animations before contrast checks and verify motion on/off. All suites pass, 0 axe violations.

## M11 Candidate v19.2 — Textora brand (v1.8.2)
- Product renamed Textora: website and app lockups, page titles, meta description, emails and authenticator label (BRAND_NAME), API name.
- New payment references start with TXR (existing UCP references still accepted).

## M11 Candidate v19.3 — Legibility and one-colour navigation (v1.8.3)
- Text enlarged across site and app (body 15–17px, small print 12–13px minimum; previously as small as 8–10px). Secondary text darkened to #3E5860; wide letter-spacing reduced; form labels in plain semibold text; inputs 15px.
- Headline slides in without fading, so it never appears washed out.
- Navigation (website top bar and app side menu) in one solid colour: deep teal with white text and icons.
- All browser suites pass; 0 accessibility violations.

## M11 Candidate v19.4 — Hero square (v1.8.3)
- Home page hero: a tilted deep-teal rounded square (option A of three mockups) sits behind the orbit; the orbit lines, Textora badge and SMS/Voice/API/Wallet tiles sit on top and overhang its edges. The square drifts slightly against the pointer for depth (off for reduce-motion). Phone layout tuned so everything fits.
- Tablet widths (561–900px): the orbit keeps its desktop width so the tiles overhang the square there too.

## M11 Candidate v19.5 — Paid hosting (v1.8.3)
- The preview moves off Render's free tier: always-on web service (`0.5c-512mb`) and Textora's own PostgreSQL 16 database (`textora-db`, `0.1c-256mb`, 1 GB, internal access only). Removes the 26 December 2026 expiry and the sleep after 15 minutes idle that paused scheduled work.
- New one-time data copy at start-up (`apps/api/src/copy-database.ts`): copies only into an empty database, read-only snapshot of the source, one target transaction, schema check, foreign keys re-validated, row counts compared per table. Rehearsed locally on a Render-like server (12,474 rows, 83 tables); evidence in `tests/v19-evidence/hosting-move/`.

## M11 Candidate v19.6 — Platform services diagram in motion (v1.8.3)
- The "One core. Many channels." diagram was static apart from its fade-in. It now builds row by row as it scrolls into view, then loops a 3.6-second "request": a channel lights up, a peach dot runs to the API gateway (which glows), on to a shared service (which lights up), and down to the infrastructure row. Each cycle a different channel and shared service take a turn.
- The text arrows are now drawn connectors (hidden from screen readers); the five channels sit in one row (OMNICHANNEL no longer wraps alone; full width on phones).
- Off for "reduce motion". Checked: axe 0 violations across 16 views; workspace browser test 39/39 with a new check that the diagram animates. Preview: `tests/v19-evidence/screenshots/architecture-motion.gif`.

## M11 Candidate v19.7 — Glassmorphism and neumorphism (hero and architecture) (v1.8.3)
- Hero: frosted-glass SMS/Voice/API/Wallet tiles and Textora badge over the teal square (real backdrop blur, light edge and sheen). Neumorphic controls on the left: the badge pill is pressed in; both buttons are raised and press in when clicked; the two feature pills are raised with their icons in pressed-in wells.
- Architecture: the panel is frosted glass with soft peach and teal light behind the frost; the gateway is a teal glass bar; channel and shared-service chips are raised neumorphic keys, and the one carrying the request presses in, in peach (the animation keyframes were rebuilt so the press is smooth); the foundation row is pressed into the surface; the connectors are grooves the request runs along.
- Solid surfaces for people who ask their device for reduced transparency.
- Fix (found while testing): with "reduce motion" on, the hero headline still slid in for 0.6 s because an earlier `!important` rule outranked the switch-off. It no longer moves.
- Checked: axe 0 violations across 16 views; sign-in test 9/9 (no overflow at 390 px); workspace browser test 39/39.

## M11 Candidate v19.8 — Sign-in section: glassmorphism and neumorphism (v1.8.3)
- The sign-in card is frosted glass with soft teal and peach light behind the frost. "Sign in / Create account" is a soft toggle (the chosen side is raised out of a pressed-in track). Fields are pressed into the card and show a teal edge and peach ring when focused. Buttons are raised and press in when clicked. The "Secure customer access" badge is pressed in, as in the hero.
- Scoped to the landing sign-in section; the unsubscribe and payment pages are unchanged. Solid card for reduced transparency.
- Checked: axe 0 violations across 16 views; sign-in 9/9; account security 18/18; workspace 39/39; no overflow at 390 px.


## M11 Candidate v20.0 — Real providers ready, go-live checklist (v1.9.0)
- **SMS: Arkesel and Hubtel.** Adapters send through the real provider when its credentials are set (`ARKESEL_API_KEY`, or `HUBTEL_SMS_CLIENT_ID` + `HUBTEL_SMS_CLIENT_SECRET`) and `SMS_DEFAULT_PROVIDER` names it. A provider is offered only when its credentials are present. `ARKESEL_SANDBOX=true` tests without delivering.
- **Delivery reports fixed and secured.** The old receipt endpoint could not see any message (no tenant context under row-level security), was blocked by the CSRF check for outside callers, and anyone with a CSRF token pair could post fake receipts. It now accepts Arkesel's `?sms_id=&status=` callback (GET or POST) authenticated by a per-provider token in the address, or the shared `X-Webhook-Secret`; runs as the platform; never downgrades a final status; keeps every report; and is exempt from the per-IP limit so bulk reports are not lost. Hubtel documents no callback, so its statuses are fetched every 2 minutes.
- **Payments: Paystack mobile money** (MTN MoMo, Telecel Cash, AirtelTigo Money). Charges in pesewas with the payer's local number. `POST /api/v1/webhooks/paystack` checks the newer `Paystack-Signature` (timestamped, 5-minute window) or the older `X-Paystack-Signature` over the exact bytes received. Money is counted only when amount and currency match; a mismatch is held for review. A worker asks Paystack about pending payments every 2 minutes (missed webhooks) and fails prompts not approved within 30 minutes.
- **Production rules.** With `NODE_ENV=production`, start-up refuses the test SMS provider, test payments, Arkesel sandbox, preview test numbers and a short webhook secret (fake email was already refused). Unset `COLLECTIONS_PROVIDER` means no payments in production instead of test payments.
- **Go-live checklist** for the Platform Owner (Compliance page, `GET /api/v1/admin/readiness`): which real services are connected, never their values.
- **Workers** no longer start a run while the previous one is still going (slow providers).
- **Uptime monitoring** without a new account: `.github/workflows/uptime.yml` checks `/ready`, the portal and the certificate every 15 minutes; failures email the schedule's owner.
- Migration `021_real_providers.sql`. Tests: 144 (27 new: `providers.test.ts` 17, `providers.db.test.ts` 10). See `docs/GO_LIVE.md`.
