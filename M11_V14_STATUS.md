# M11 Candidate v14 status

**M11 remains OPEN – NOT APPROVED FOR PRODUCTION.**

v14 implements gate G09: email verification, password reset/change and TOTP two-step sign-in with recovery codes, plus an SMTP/outbox email adapter. Verified locally against PostgreSQL 16 and Chrome: 61/61 automated tests, 18/18 account-security browser checks, backup/restore drill, `npm audit` 0 vulnerabilities. See `V14_ACCOUNT_SECURITY_REPORT.md`.

Open blocking gates: G08 (DB-outage test), G11 (monitoring), G12 (business approvals), G13 (penetration test), G14 (a11y audit, load/failover). G09 needs a real email provider configured before launch.
