# Testing guide (v19)

All commands run from the repository root. They need PostgreSQL to be running (`docker compose up -d`) and `.env` to exist (`Copy-Item .env.example .env`).

| What | Command | Needs |
|---|---|---|
| Migrate, harden roles, DB security checks C1–C6 | `npm run db:setup` | Docker Postgres |
| Typecheck API and web | `npm run typecheck` | none |
| Unit, API and integration tests | `npm test` | `npm run db:setup` done first |
| Production build | `npm run build` | none |
| Owner audit check C7 | `psql -h localhost -U ucp_migrator -d ucp_dev -f tests/db/verify_audit_owner.sql` (password in `.env.example`) | psql, or `docker exec -i ucp-postgres psql -U ucp_migrator -d ucp_dev < tests/db/verify_audit_owner.sql` |
| Backup and restore drill | `bash tests/dr/run-local-drill.sh` with `ADMIN_URL`, `SOURCE_DB`, `BACKUP_URL`, `API_URL_TEMPLATE` set (see the script header) | bash, age, pg_dump and pg_restore (WSL or Linux) |
| Browser auth test | `npm run dev` in one terminal, then `python tests/browser/auth_flow.py` in another | `pip install playwright` and `python -m playwright install chromium` |
| Browser account-security test (verification, MFA, reset) | `npm run dev`, then `python tests/browser/account_security_flow.py` | As above, plus `psql` on PATH to read the local email outbox |
| Windows one-shot runner | `powershell -ExecutionPolicy Bypass -File .\scripts\run-m11-local-gates.ps1` | Docker Desktop |

## Important rules
- The tests connect with `DATABASE_URL`, which must be the restricted `ucp_api` login. Running them as a superuser or table owner bypasses row-level security and makes the isolation tests meaningless. Check C1 fails deliberately in that case.
- Integration tests create uniquely named users and organisations. They do not clean up after themselves, so use a dev or test database only.
- Migrations are re-runnable, but from v13 on they must be treated as immutable. Add new numbered files for changes.
- The G09 tests read verification and reset links from the `email_outbox` table, so they need `EMAIL_TRANSPORT=outbox`, which is the default outside production.
- `test/helpers.ts` clears only the IP-keyed limiter windows before the DB test files run, because every request comes from 127.0.0.1. Per-account limits are still asserted.

## v15 additions
| What | Command |
|---|---|
| Database outage + concurrency tests | part of `npm test` |
| Load test | `npm run build`, then start the API with `API_RATE_LIMIT_PER_MINUTE=1000000` (`npm run start --workspace @ucp/api`), then `node tests/load/run-load.mjs http://127.0.0.1:4100 15 50` |
| Accessibility audit | `npm run dev`, then `python tests/browser/a11y_audit.py` |

## v19 additions
| What | How |
|---|---|
| Virtual-number API tests | part of `npm test` (`numbers.db.test.ts`, `numbers.test.ts`) |
| Virtual-number browser test | preview mode with an owner email: `REQUIRE_EMAIL_VERIFICATION=false PLATFORM_OWNER_EMAIL=<new> API_RATE_LIMIT_PER_MINUTE=5000 npm run dev`, then `OWNER_EMAIL=<same> python tests/browser/numbers_flow.py` |

## v18 additions
| What | How |
|---|---|
| Two-way SMS / USSD / payments API tests | part of `npm test` (`engagement.db.test.ts`, `engagement.test.ts`) |
| Workspace browser test | start the dev server in preview mode: `REQUIRE_EMAIL_VERIFICATION=false PROVIDER_WEBHOOK_SECRET=<24+ chars> API_RATE_LIMIT_PER_MINUTE=5000 npm run dev`, then `python tests/browser/workspace_flow.py` |
| Other browser suites | run with email confirmation ON (the default): they follow the emailed link, then use the side menu |

## v17 additions
| What | How |
|---|---|
| Messaging API tests | part of `npm test` (`messaging.db.test.ts`, `messaging.test.ts`) |
| Messaging Studio browser test | `npm run dev` (with `API_RATE_LIMIT_PER_MINUTE=5000`), then `python tests/browser/messaging_flow.py`. Needs `psql` on PATH: it reads the email outbox and approves the test sender ID as the review workflow would. |

Workers run inside the API. Tests call `runSchedulerOnce`, `runDispatchOnce` and `runBirthdaysOnce` directly; set `MESSAGING_WORKERS=false` to stop the timers.

## v16 additions
| What | Command |
|---|---|
| Metrics and compliance API tests | part of `npm test` |
| Compliance browser test | start the dev server with `PLATFORM_OWNER_EMAIL=<new address>` and `API_RATE_LIMIT_PER_MINUTE=5000`, then `OWNER_EMAIL=<same address> python tests/browser/compliance_flow.py` |

Running several browser suites back to back from one machine trips the platform's own per-IP limit (240 requests per minute). Start the dev server with `API_RATE_LIMIT_PER_MINUTE=5000` for test sessions.

## Test inventory (v16: 75 automated tests, adding `metrics.test.ts` 2 and `compliance.db.test.ts` 5; v15: 68 automated tests; v14 table below plus `db-outage.db.test.ts` 4 and `concurrency.db.test.ts` 3)
| File | Tests | Needs DB |
|---|---|---|
| `app.test.ts` | 10 | yes |
| `auth.test.ts` / `tenant-context.test.ts` | 3 / 1 | no |
| `account-crypto.test.ts` (RFC 6238 vectors, encryption, codes) | 12 | no |
| `email-smtp.test.ts` (local SMTP server, production guards) | 4 | no |
| `integration.db.test.ts` (v13: auth lifecycle, tenant isolation, rate limits) | 13 | yes |
| `account-security.db.test.ts` (v14: verification, reset, change, MFA) | 18 | yes |

