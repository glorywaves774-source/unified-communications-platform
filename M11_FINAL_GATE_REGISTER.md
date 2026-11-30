# M11 Final Gate Register — Candidate v14

Date: 2026-11-30
Decision: **OPEN — NOT APPROVED FOR PRODUCTION**

v13 executed the gates that v9–v12 could not run (`V13_VERIFICATION_REPORT.md`, `tests/v13-evidence/`). v14 implemented G09 (`V14_ACCOUNT_SECURITY_REPORT.md`, `tests/v14-evidence/`). "Local evidence" means verified on a single Linux host with PostgreSQL 16; it is not production evidence.

| ID | Acceptance gate | v13 status | Evidence | Release effect |
|---|---|---|---|---|
| G01 | Genuine npm lockfile committed | **PASSED** — generated from the registry, lockfile v3, committed | 01 | Cleared |
| G02 | Clean install using `npm ci` | **PASSED** (clean copy) | 03 | Cleared |
| G03 | API/web typecheck, tests, production builds | **PASSED** — v14: 61/61 tests; `npm audit` 0 vulnerabilities | 04, 07, 09 | Cleared (re-run on Windows recommended) |
| G04 | Migrations on clean and upgrade databases | **PASSED (local)** — v14: 16/16 on clean DB; 016 applied over populated v13 DB; re-run over populated DB passes. 2 migration defects fixed. No down-migrations (restore-based recovery) | 02, 05 | Cleared for local; repeat on staging |
| G05 | RLS across tenant tables, pooled-context reset, restricted runtime role | **PASSED (local)** — C1–C5, integration cross-tenant tests; pooled-client leak fixed. Caveats: RLS not FORCED; identity tables app-layer only | 05, 07 | Cleared for local; include in pen test |
| G06 | Runtime/migration role separation; audit mutation denial | **PASSED (local)** — C1, C6, C7. Superuser can still disable triggers | 05, 06 | Cleared for local |
| G07 | Cookie login/refresh/logout, CSRF, origin, browser, session authorization | **PASSED (local)** — integration + real Chrome (9/9). Cross-site HTTPS production cookies untested | 07, 10 | Partially cleared |
| G08 | Shared rate limiting across replicas; DB-outage behaviour | **PARTIAL** — two replicas share one limit (verified). DB-outage fail-closed path not tested; no load test | 07 | Blocking until outage test |
| G09 | Email verification, password reset, MFA | **IMPLEMENTED & PASSED (local)** — 18 integration + 12 crypto + 4 SMTP tests, 18/18 Chrome checks, mutation-checked. Open: real email provider + SPF/DKIM/DMARC; admin MFA-reset procedure | v14: 07, 12 | Cleared for local; provider setup before launch |
| G10 | Encrypted backup, isolated restore, integrity and app smoke tests | **PASSED (local drill)** — v14: encryption, tamper detection, 68/68 table counts, C1–C6 on restore, pre-backup user login. Production schedule, offsite storage, key custody not done | 08 | Cleared for local; production drill needed |
| G11 | External monitoring and alert delivery | Not configured | — | **Blocking** |
| G12 | RPO/RTO, retention, incident response, customer notification approval | No business sign-off | — | **Blocking** |
| G13 | Independent security review / penetration test | Not performed | — | **Blocking** |
| G14 | Accessibility/responsive, load/concurrency/failover | **PARTIAL** — auth form a11y fixed; no overflow at 390 px. No WCAG audit, load or failover tests | 10 | Blocking |

## Next actions (in order)
1. On Windows 11 with Docker Desktop: `docker compose down -v` (only if an older local volume exists; deletes dev data), then run `scripts/run-m11-local-gates.ps1` and keep the JSON summary.
2. Push to GitHub and confirm the workflow passes.
3. G08/G14: add the database-outage test for the limiter, a basic load test, and a WCAG accessibility pass.
4. G11: configure external monitoring and alert delivery (uptime, error rate, DB health, backup success).
5. Choose an email provider; configure SMTP, SPF/DKIM/DMARC; send test verification/reset emails (G09 production readiness).
6. G12: approve RPO/RTO, retention, incident-response and customer-notification procedures; document the admin MFA-reset identity check.
7. G13: commission an independent penetration test; remediate critical/high findings.
8. Named technical, security and business sign-off. Only then close M11 and begin M12 production activities.
