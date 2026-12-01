# Going live: connecting real email, SMS and payments (v20)

Everything below is entered in the **Render dashboard** → `ucp-preview-xxxk` → **Environment** → **Edit** → **Save, rebuild, and deploy**. Keys are typed there by the account owner; they are never put in this repository or in chat. Progress shows on the Platform Owner's **Compliance** page under **Technical go-live** (it reports whether each setting is present, never its value).

Order: email → SMS → payments → production mode. Each step works on its own and can be tested on the preview before the next.

## 1. Email (any SMTP service: Amazon SES, Brevo, Zoho Mail, Mailgun…)
1. In the email service, verify the sending domain `kayronglobaltech.com`. It gives DNS records (SPF, DKIM, sometimes a return-path CNAME). Add them in **cPanel → Zone Editor** for kayronglobaltech.com (the domain's DNS lives there, not at Namecheap Advanced DNS).
2. Create SMTP credentials in the service.
3. Set in Render:

| Setting | Value |
|---|---|
| `EMAIL_TRANSPORT` | `smtp` |
| `SMTP_HOST` | from the service, e.g. `email-smtp.eu-west-1.amazonaws.com`, `smtp-relay.brevo.com`, `smtp.zoho.com` |
| `SMTP_PORT` | `587` (or `465` with `SMTP_SECURE=true`) |
| `SMTP_USER`, `SMTP_PASSWORD` | the SMTP credentials |
| `EMAIL_FROM` | e.g. `Textora <no-reply@kayronglobaltech.com>` (on the verified domain) |

4. Test: use **Forgot password** on the sign-in page with your own address. The email should arrive within a minute; the service's log shows the send.
5. Then set `REQUIRE_EMAIL_VERIFICATION=true` and remove `EMAIL_OUTBOX_LOG`.

## 2. SMS
### Arkesel
| Setting | Value |
|---|---|
| `ARKESEL_API_KEY` | from Arkesel → Dashboard → API keys (SMS API v2) |
| `SMS_DEFAULT_PROVIDER` | `arkesel` |
| `ARKESEL_SANDBOX` | `true` for a first trial (Arkesel accepts but does not deliver); remove it to go live |

Delivery reports need nothing more: every message tells Arkesel to report back to `https://textora.kayronglobaltech.com/api/v1/webhooks/sms/arkesel?token=…` (the token comes from `PROVIDER_WEBHOOK_SECRET`; changing that secret changes the address automatically).

### Hubtel
| Setting | Value |
|---|---|
| `HUBTEL_SMS_CLIENT_ID`, `HUBTEL_SMS_CLIENT_SECRET` | from Hubtel → Programmable SMS API keys (fund the SMS API wallet too) |
| `SMS_DEFAULT_PROVIDER` | `hubtel` |

Hubtel documents no delivery callback; Textora asks Hubtel for each message's status every 2 minutes for up to 72 hours.

### Sender IDs (both providers)
Each organisation's sender ID must be **approved in Textora** (Sender IDs page, reviewed by the Platform Owner) **and registered with the provider** (Arkesel or Hubtel dashboard). Sender IDs are at most 11 characters. Until the provider approves one, messages from it fail with `sender_not_allowed`.

**Test:** Messaging Studio → send to your own phone from an approved sender ID. The message shows *Accepted*, then *Delivered* when the provider confirms.

## 3. Payments: Paystack mobile money
1. Paystack dashboard → **Settings → API Keys & Webhooks**: copy the **test** secret key first (`sk_test_…`).
2. Set the webhook URL to `https://textora.kayronglobaltech.com/api/v1/webhooks/paystack`.
3. Optional but recommended: **Developers → API configuration → Webhook signing secret** → generate; copy the `whsec_…` value.
4. Set in Render:

| Setting | Value |
|---|---|
| `PAYSTACK_SECRET_KEY` | `sk_test_…`, later `sk_live_…` |
| `PAYSTACK_WEBHOOK_SIGNING_SECRET` | `whsec_…` (optional) |
| `PAYSTACK_RECEIPT_EMAIL` | an address you control (Paystack requires an email on every charge; pay pages don't ask payers for one). Defaults to `EMAIL_FROM` |
| `COLLECTIONS_PROVIDER` | `paystack` |

5. Test with the test key: create a payment link, open it, pay with a Paystack test mobile-money number. The payment turns *Successful* when Paystack's webhook arrives (or within ~5 minutes through the catch-up check).
6. When Paystack has activated the business, replace the key with `sk_live_…` (and the live `whsec_…`; test and live have separate secrets).

Notes: Telecel Cash payments that Paystack answers with an OTP request are reported as `otp_not_supported`. A Paystack "success" whose amount or currency differs from what was asked is **not** counted; it is held with `amount_mismatch_review` and logged.

## 4. Production mode
When the checklist shows email, SMS and payments ready:

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` |
| `PREVIEW_TEST_NUMBERS` | delete it |
| `REQUIRE_EMAIL_VERIFICATION` | `true` (or delete it) |

Production start-up **refuses** to run with fake email, the test SMS provider, test payments, Arkesel sandbox, preview test numbers or a webhook secret under 24 characters, so a missing setting shows as a failed deploy (with the reason in the log) rather than a silently fake service.

## 5. Monitoring and backups
- **Uptime:** `.github/workflows/uptime.yml` checks the live site every 15 minutes from GitHub (no account needed). A failure emails the GitHub account that owns the schedule. Make sure *Settings → Notifications → Actions* is on in GitHub.
- **Metrics:** set `METRICS_TOKEN` (24+ random characters, use Render's **Generate**) and point a monitoring service at `/metrics` (see `MONITORING.md`).
- **Backups:** `textora-db` is a paid Render database, so Render keeps continuous point-in-time recovery (3 days on a Hobby workspace, 7 on Pro) in the same region. For a copy outside Render, create an S3/R2/B2 bucket, run `scripts/backup-encrypted.sh` daily (a Render cron job), set `BACKUP_HEARTBEAT_URL`, and practise one restore.

## 6. Not technical, still required
- The Platform Owner's **Compliance** register (licences and registrations: NCA, Data Protection Commission, Bank of Ghana/PSP agreements, sender ID rules).
- Terms of service, privacy policy and acceptable-use policy reviewed by a lawyer before they are published.
- Business sign-off on recovery targets, retention and incident response, and an independent security test (gates G12 and G13 in `M11_FINAL_GATE_REGISTER.md`).
