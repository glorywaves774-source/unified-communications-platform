# Candidate v15 report: outage resilience, load, concurrency and accessibility

**Package:** `Unified_Communications_Stage_12_M11_Resilience_Candidate_v15.zip` · **Version:** 1.4.0 · **Date:** 2026-11-30
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.** The engineering parts of G08 and G14 now have local evidence. G11 (monitoring), G12 (business approvals) and G13 (penetration test) remain open.

v15 keeps all v13 and v14 behaviour and tests. Evidence is in `tests/v15-evidence/`.

## 1. Database outage (G08), `apps/api/test/db-outage.db.test.ts`
A TCP relay sits between the API and PostgreSQL. The test cuts it, closing live connections and refusing new ones, then restores it.

| Check | Result |
|---|---|
| During the outage, API routes answer **503** (fail closed). The limiter never lets traffic through unprotected | PASS |
| Login answers 503 during the outage, so there is no brute-force bypass | PASS |
| Error messages leak no internal detail (driver errors, hostnames) | PASS |
| `/health` stays 200 (the process is alive). `/ready` answers 503 with `databaseConnected:false` | PASS |
| Responses are bounded by connection timeouts. Nothing hangs (under 15 s) | PASS |
| **Automatic recovery** once the database returns, with no restart | PASS |
| **Fixed in v15:** if the database dropped *after* the rate check, a valid session got **401 (signed out)**. It now gets **503 (retry)** | PASS |

## 2. Concurrency (G14), `apps/api/test/concurrency.db.test.ts`
| Check | Result |
|---|---|
| 30 simultaneous wrong logins → exactly **10 × 401 and 20 × 429** (the limiter counter is atomic) | PASS |
| 20 simultaneous payment intents with one idempotency key → **exactly one record**, wallet still 0 | PASS |
| 10 simultaneous uses of one verification link → **exactly one success** | PASS |

## 3. Load (G14), `tests/load/run-load.mjs`
Run on a single local host: 50 concurrent connections for 15 seconds per scenario against the built API, with PostgreSQL 16 on the same machine. The per-IP limit was raised for the test only (`API_RATE_LIMIT_PER_MINUTE`).

| Scenario | Requests | Req/s | p50 | p97.5 | p99 | Errors | 5xx |
|---|---|---|---|---|---|---|---|
| `/health` (no database) | 201,598 | 13,440 | 3 ms | 6 ms | 9 ms | 0 | 0 |
| `/auth/me` (limiter write + session query) | 12,269 | 818 | 57 ms | 94 ms | 102 ms | 0 | 0 |
| `/wallet` (limiter + session + RLS transaction) | 11,900 | 793 | 62 ms | 84 ms | 93 ms | 0 | 0 |

All scenarios met the pass criteria: no transport errors, no 5xx, every response 200, and p99 under 1000 ms.

**Read these numbers carefully.** They measure one machine with a tiny database and no network between the API and the database. Production capacity must be measured on the real hosting, with realistic data volumes and traffic mix. Every database-backed request writes a limiter row; at high volume, moving the limiter to Redis (already provisioned) would cut that load.

## 4. Accessibility (G14), `tests/browser/a11y_audit.py`
The audit used axe-core with the WCAG 2.0, 2.1 and 2.2 A/AA rule sets, run in Chrome on 6 views: home, create account, verify-email banner, the signed-in workspace with every panel, forgot password, and mobile at 390 px. It also tested keyboard-only sign-in.

- **Before the fixes:** 2 critical rules were violated in the workspace. **10 form fields** had unlinked labels, and **4 drop-downs** had no accessible name. Across the code, **33** labels were unlinked, including in panels that were empty during the audit.
- **Fix:** all 33 labels are now programmatically linked to their fields.
- **After the fixes:** **0 violations on all 6 views**, and keyboard-only sign-in passes (Tab and Enter only, with a visible focus border).

Limits:
- Automated tools find roughly a third to a half of real accessibility problems.
- Contrast over the translucent "glass" panels cannot be fully judged automatically.
- No screen-reader walkthrough (NVDA, VoiceOver) and no 200% zoom review were done. A manual review is still needed before launch.

## 5. Other changes
- Panel text areas and drop-downs now use the dark theme (previously browser-default white).
- `API_RATE_LIMIT_PER_MINUTE` setting, default 240.
- `BRAND_NAME` is quoted in `.env.example`, so shells read the file correctly.
- Online-preview support, tested against a Render-like database where the login is not a superuser:
  - single-address hosting (`WEB_DIST_DIR`) and `PORT` support;
  - `COOKIE_SECURE`;
  - the `render-start` boot script;
  - `secure_roles.sql` now skips extension-owned functions (a managed-database fix).

  See `docs/ONLINE_PREVIEW.md`. **Not deployed:** Render requires a payment card on the account for a second database.
- The code is now in the private GitHub repository `glorywaves774-source/unified-communications-platform`.

## 6. Totals
- **68/68** automated tests (v14: 61).
- Browser checks: 9/9 auth, 18/18 account security, accessibility 7/7 views clean.
- Database checks C1–C7 pass.
- Backup/restore drill passes.
- `npm audit`: 0 vulnerabilities.
