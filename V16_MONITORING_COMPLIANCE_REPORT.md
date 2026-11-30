# Candidate v16 report: monitoring and the compliance register

**Package:** `Unified_Communications_Stage_12_M11_Monitoring_Compliance_Candidate_v16.zip` · **Version:** 1.5.0 · **Date:** 2026-11-30
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.**
- The in-platform part of G11 (monitoring) is done. Connecting an external alerting service and recording a test alert are still open.
- The compliance dashboard from master spec §14 is built.
- G12 (business approvals) and G13 (penetration test) remain open.

Evidence is in `tests/v16-evidence/`.

## 1. Monitoring (G11, in-platform part)
- **`GET /metrics`** exposes Prometheus text: request counts and latency per route template, API error codes, database reachability and probe latency, connection-pool usage, email delivery failures, uptime and memory.
  - It is **disabled unless `METRICS_TOKEN` is set** and then requires that bearer token.
  - Tests prove that no IDs, emails, tokens or query strings ever appear in it, that the output is valid exposition text, and that wrong or missing tokens are refused.
- **Structured JSON request logs:** one line per request carrying the request ID, route template, status, duration and error code. They never include cookies, headers, bodies or query strings. They are on by default in production and staging.
- **8 alert rules** (`ops/monitoring/alert-rules.yml`):
  - API down;
  - database unreachable;
  - 5xx rate;
  - slow p99 latency;
  - database pool saturation;
  - suspected credential stuffing;
  - two-step sign-in failure spikes;
  - email delivery failures.
- **Runbook** (`docs/MONITORING.md`): what each alert means and what to do.
- **Backup dead-man switch:** `BACKUP_HEARTBEAT_URL` is pinged only after a successful encrypted backup, so a monitoring service can alert when backups stop.
- **Not verified:** the alert rules are standard Prometheus syntax and valid YAML, but they were **not** checked with `promtool` or evaluated by a live Prometheus. The sandbox's safety check refused to download and run that binary. Validate them when connecting the monitoring service.

## 2. Compliance register (master spec §14)
Only the Platform Owner can use it. It is a portal screen backed by migration `017_compliance_register.sql`.

- It is seeded with the **nine "confirm before commercial operation" items** from the master specification, covering the NCA, the Data Protection Commission, carriers, the payment gateway, consumer controls and equipment. All start as **Not started**.
  - Titles say "confirm", because the exact licence categories must come from the NCA and legal counsel, not from software.
- For each requirement it tracks status, reference number, submitted, approval and expiry dates, the responsible officer, notes, evidence records (where the signed document is kept, plus an optional SHA-256 fingerprint) and next actions with owners and due dates.
- **Approval can't be faked.** "Approved" needs a reference number, an approval date **and** at least one evidence record. Database constraints and a trigger enforce this, so it holds even if the API is bypassed. "Not applicable" needs a written reason of at least 20 characters, and the expiry date must be after the approval date.
- Dashboard tiles show:
  - **launch blockers**, with "Not ready for commercial launch" until every launch-blocking requirement is approved and unexpired;
  - approved, in progress and not started counts;
  - expiring within 60 days, expired, and overdue actions.
- Every change is written to the append-only audit log and shown as history.

**Tests:**
- 5 API integration tests, covering access control, the approval rules, expiry and overdue tracking, validation and audit.
- A mutation check: removing the Platform-Owner restriction makes the tests fail.
- An **11/11 Chrome test**. It covers:
  - an ordinary customer can't see the screen;
  - the owner sees the nine seeded items and "not ready";
  - approval without evidence is refused with a clear message;
  - evidence and actions can be recorded;
  - a requirement can then be approved, and the history is recorded;
  - axe finds **0 WCAG A/AA violations** in the panel;
  - the test cleans up its own data.

## 3. Fixes found while building
- **Fonts now come from the platform itself instead of Google Fonts.**
  - Visitor IP addresses are no longer sent to Google, which is a data-protection improvement.
  - The portal works offline and behind strict firewalls.
  - All font rules now name backup fonts. Previously text fell back to a serif font whenever Google was unreachable.
- Compliance screen: the confirmation message was wiped by the reload after saving. List items are now left-aligned.
- Test clean-up: tests remove the compliance records they create, so a developer's register never fills with test data. Audit events stay, because the log is append-only.
- Repeated browser test runs from one machine trip the platform's own 240-per-minute limit, which is correct behaviour. Browser suites now document starting the dev server with `API_RATE_LIMIT_PER_MINUTE=5000`. **Launch note:** 240 per IP may be too low for offices where many users share one connection. Tune it with real traffic.

## 4. Totals (clean-room run on a fresh database)
- **75/75** automated tests, up from 68 (2 metrics + 5 compliance added).
- Browser checks:
  - auth 9/9;
  - account security 18/18;
  - compliance 11/11;
  - accessibility 7/7 views at 0 violations, plus 0 in the compliance panel.
- Database checks C1–C7 pass, the backup/restore drill passes, and `npm audit` reports 0 vulnerabilities.
