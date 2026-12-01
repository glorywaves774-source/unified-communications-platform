# M11 Final Gate Register — Candidate v19

Date: 2026-11-30
Decision: **OPEN — NOT APPROVED FOR PRODUCTION**

v13 executed the gates that v9–v12 could not run (`V13_VERIFICATION_REPORT.md`, `tests/v13-evidence/`). v14 implemented G09 (`V14_ACCOUNT_SECURITY_REPORT.md`, `tests/v14-evidence/`). v15 added outage, load, concurrency and accessibility evidence (`V15_RESILIENCE_LOAD_A11Y_REPORT.md`, `tests/v15-evidence/`). v16 added in-platform monitoring and the compliance register (`V16_MONITORING_COMPLIANCE_REPORT.md`, `tests/v16-evidence/`). v17 added messaging product features (`V17_MESSAGING_FEATURES_REPORT.md`, `tests/v17-evidence/`); it changes no gate status. v18 added the workspace app, two-way SMS, USSD and payment collection in test mode (`V18_WORKSPACE_TWO_WAY_USSD_PAYMENTS_REPORT.md`, `tests/v18-evidence/`); it adds compliance item BOG-PAYMENT-COLLECTION and changes no gate status. v19 added virtual numbers (`V19_VIRTUAL_NUMBERS_REPORT.md`, `tests/v19-evidence/`); it adds compliance item NCA-NUMBER-ASSIGNMENT and changes no gate status. "Local evidence" means verified on a single Linux host with PostgreSQL 16; it is not production evidence.

| ID | Acceptance gate | v13 status | Evidence | Release effect |
|---|---|---|---|---|
| G01 | Genuine npm lockfile committed | **PASSED** — generated from the registry, lockfile v3, committed | 01 | Cleared |
| G02 | Clean install using `npm ci` | **PASSED** (clean copy) | 03 | Cleared |
| G03 | API/web typecheck, tests, production builds | **PASSED** — v14: 61/61 tests; `npm audit` 0 vulnerabilities | 04, 07, 09 | Cleared (re-run on Windows recommended) |
| G04 | Migrations on clean and upgrade databases | **PASSED (local)** — v14: 16/16 on clean DB; 016 applied over populated v13 DB; re-run over populated DB passes. 2 migration defects fixed. No down-migrations (restore-based recovery) | 02, 05 | Cleared for local; repeat on staging |
| G05 | RLS across tenant tables, pooled-context reset, restricted runtime role | **PASSED (local)** — C1–C5, integration cross-tenant tests; pooled-client leak fixed. Caveats: RLS not FORCED; identity tables app-layer only | 05, 07 | Cleared for local; include in pen test |
| G06 | Runtime/migration role separation; audit mutation denial | **PASSED (local)** — C1, C6, C7. Superuser can still disable triggers | 05, 06 | Cleared for local |
| G07 | Cookie login/refresh/logout, CSRF, origin, browser, session authorization | **PASSED (local)** — integration + real Chrome (9/9). Cross-site HTTPS production cookies untested | 07, 10 | Partially cleared |
| G08 | Shared rate limiting across replicas; DB-outage behaviour | **PASSED (local)** — two replicas share one limit; 30 simultaneous attempts counted exactly; DB outage fails closed (503), /ready reports it, automatic recovery without restart | v13: 07; v15: tests | Cleared for local; repeat on staging |
| G09 | Email verification, password reset, MFA | **IMPLEMENTED & PASSED (local)** — 18 integration + 12 crypto + 4 SMTP tests, 18/18 Chrome checks, mutation-checked. Open: real email provider + SPF/DKIM/DMARC; admin MFA-reset procedure | v14: 07, 12 | Cleared for local; provider setup before launch |
| G10 | Encrypted backup, isolated restore, integrity and app smoke tests | **PASSED (local drill)** — v14: encryption, tamper detection, 68/68 table counts, C1–C6 on restore, pre-backup user login. Production schedule, offsite storage, key custody not done | 08 | Cleared for local; production drill needed |
| G11 | External monitoring and alert delivery | **PARTIAL** — v20: outside uptime check (GitHub, every 15 min: `/ready`, portal, certificate; email on failure). In-platform done: token-protected Prometheus `/metrics` (privacy-tested), JSON request logs, 8 alert rules, runbook, backup heartbeat. Open: connect a monitoring service, validate rules with promtool, send and record a test alert | v16 | **Blocking** until a test alert is received |
| G12 | RPO/RTO, retention, incident response, customer notification approval | No business sign-off | — | **Blocking** |
| G13 | Independent security review / penetration test | Not performed | — | **Blocking** |
| G14 | Accessibility/responsive, load/concurrency/failover | **PARTIAL → mostly PASSED (local)** — axe WCAG 2.x A/AA: 0 violations on 7 views (33 label defects fixed); keyboard-only sign-in; 390 px layout; load 50 conns: ~800 req/s DB routes, p99 ≈ 100 ms, 0 errors; concurrency tests pass. Open: manual screen-reader/zoom review; load test on real hosting; multi-host failover | v15 | Manual a11y review + hosted load test before launch |

## Next actions (in order)
1. Online preview: add a payment card on Render (or wait for the free database slot), then deploy from the private GitHub repository (`docs/ONLINE_PREVIEW.md`).
2. On Windows 11 with Docker Desktop: run `scripts/run-m11-local-gates.ps1` and keep the JSON summary (optional; Linux verification is complete).
3. G11: connect a monitoring service to `/metrics` and `/ready`, load `ops/monitoring/alert-rules.yml`, set the backup heartbeat, and record a received test alert (`docs/MONITORING.md`).
3b. Use the in-portal Compliance register (Platform Owner) to track NCA, DPC, carrier and payment approvals with evidence.
4. Choose an email provider; configure SMTP, SPF/DKIM/DMARC (G09 production readiness).
5. G14: manual screen-reader (NVDA/VoiceOver) and 200% zoom review; load test on the chosen hosting.
6. G12: approve RPO/RTO, retention, incident response, customer notification, admin MFA-reset identity check.
7. G13: independent penetration test; remediate critical/high findings.
8. Named technical, security and business sign-off; then close M11 and begin M12.
