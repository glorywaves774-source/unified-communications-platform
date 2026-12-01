# Monitoring and alerting runbook (v16)

## What the platform provides (built in, tested)
- **`GET /health`** (no auth): the process is alive. Use it for load-balancer liveness checks.
- **`GET /ready`** (no auth): returns 503 when the database is unreachable. Use it for readiness and uptime checks.
- **`GET /metrics`** returns Prometheus text. It is **off unless `METRICS_TOKEN` is set** (24+ random characters) and requires `Authorization: Bearer <METRICS_TOKEN>`. It reports:
  - request counts and latency per route template (`ucp_http_requests_total`, `ucp_http_request_duration_seconds`);
  - API error codes (`ucp_api_errors_total`);
  - database reachability and probe latency (`ucp_db_up`, `ucp_db_probe_seconds`);
  - pool usage (`ucp_db_pool_*`);
  - email delivery failures in the last hour;
  - uptime and memory.

  Labels never contain IDs, emails, tokens or query strings. This is enforced by tests.
- **Structured JSON request logs:** one line per request with time, level, request ID, method, route template, status, duration and error code. They are on by default in `production` and `staging` and controlled by `LOG_REQUESTS=true|false`. They contain no cookies, headers, bodies or query strings.
- **Alert rules:** `ops/monitoring/alert-rules.yml` holds 8 Prometheus rules covering availability, performance and security.
- **Backup heartbeat:** set `BACKUP_HEARTBEAT_URL` and `scripts/backup-encrypted.sh` pings it **only after a successful backup**. Configure the monitoring service to alert when pings stop (for example, more than 26 hours apart for a daily backup).

## Outside uptime check (v20, no extra account)
`.github/workflows/uptime.yml` runs on GitHub every 15 minutes (GitHub may start it a few minutes late). It:
- calls `https://textora.kayronglobaltech.com/ready` up to three times, 30 seconds apart, and passes only on HTTP 200 with `"databaseConnected":true`;
- loads the portal page;
- fails if the TLS certificate has fewer than 14 days left.

A failed run makes GitHub email the account that owns the schedule (GitHub *Settings → Notifications → Actions*). It can also be started by hand from the repository's **Actions** tab (*Run workflow*). GitHub pauses schedules in a public repository after 60 days without commits; re-enable it from the Actions tab if that happens. It is one region and one channel (email): the items below still apply for phone alerts and metrics.

## Delivery-status and payment checks (v20)
- `hubtel-receipts` (every 2 minutes): asks Hubtel for the status of messages sent in the last 72 hours that have no final status.
- `payment-reconcile` (every 2 minutes): asks Paystack about pending payments older than 3 minutes; marks prompts not approved within 30 minutes as failed.
- A worker run is skipped while the previous run of the same worker is still going.
- `[payments] … held for review` in the logs means Paystack reported success for a different amount or currency. The payment is **not** counted. Compare it in the Paystack dashboard and settle it by hand.

## What still needs an outside service (G11 open)
1. Pick a monitoring service that reads Prometheus metrics: Grafana Cloud, Better Stack, a self-hosted Prometheus with Alertmanager, or similar.
2. Point it at `https://<api>/metrics` with the bearer token, and load `alert-rules.yml`.
3. Set an external uptime check on `https://<api>/ready` from at least two regions (include West Africa if offered).
4. Route critical alerts to a phone (SMS or push) and warnings to email or chat. **Send a test alert and confirm it arrives.** G11 closes only after that test is recorded.
5. Set the backup heartbeat check.

Not verified in v16: the alert queries are standard PromQL but have **not** been validated with `promtool` or evaluated by a live Prometheus. Do both when connecting the service.

## Alert responses
### UcpApiDown
The API isn't answering. Check the hosting dashboard for crashes or deploy failures, then the logs for `"level":"error"`. With the preview boot script, a failing database security check (C1–C6) stops start-up **on purpose**: fix the database roles before restarting.

### UcpDatabaseUnreachable
Requests are failing closed with 503, which is correct and safe behaviour. Check the database provider's status, its connection limits and its credentials. The API reconnects by itself and needs no restart (verified in `db-outage.db.test.ts`).

### UcpHigh5xxRate
Find the failing route in `ucp_http_requests_total{status=~"5.."}`, then match `requestId`s in the logs. Roll back the last deploy if it started after a release.

### UcpSlowRequests
Compare `ucp_db_probe_seconds` with the request latency. If the database is slow, check the provider's metrics and slow queries. If the pool is waiting, see the next alert.

### UcpDbPoolSaturated
Raise `DB_POOL_MAX` within the database's connection limit, or add an instance. Look for long-running queries.

### UcpLoginAttackSuspected
Sign-in limits are already blocking repeated attempts. Check which IP ranges are involved, consider a WAF or edge rate limit, and watch for successful logins from those sources in `audit_events`.

### UcpMfaFailuresSpike
Possibly someone holding stolen passwords who can't pass two-step sign-in. Review `auth.mfa.failed` events in `audit_events` by user, and contact the affected users.

### UcpEmailDeliveryFailing
Check the SMTP provider's status and credentials, and the `email_outbox.error` column. Users can't verify or reset passwords while this persists.
