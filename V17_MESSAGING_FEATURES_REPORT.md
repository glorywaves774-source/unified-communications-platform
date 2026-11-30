# Candidate v17 report: bulk-SMS features at parity with Ghanaian platforms

**Package:** `Unified_Communications_Stage_12_M11_Messaging_Studio_Candidate_v17.zip` · **Version:** 1.6.0 · **Date:** 2026-11-30
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.** This release adds product features. It does not close any external gate (G11 alert test, G12 business sign-off, G13 penetration test).

Evidence is in `tests/v17-evidence/`.

## 1. Why
The owner asked for the customer-facing features offered by established Ghanaian bulk-SMS platforms (Arkesel, mNotify) to be added to this platform. We reviewed their public product pages and built equivalents of the features that need no outside contract. We did not copy their code, text or branding.

## 2. What was added

| Feature | Where | Notes |
|---|---|---|
| Contact groups | API `/api/v1/sms/groups…`, studio tab "Import & groups" | Create and delete groups, add and remove members. Shows reachable (not opted out) counts. Tenant-isolated. |
| CSV / Excel import | Studio tab "Import & groups" | Columns: phone, first_name, last_name, date_of_birth. Any other column becomes a custom field. Local numbers (024…, 233…) are converted to +233. Imported contacts can also be added to a group. |
| Templates with merge fields | API `/api/v1/sms/templates…`, studio tab "Templates" | Merge fields: `{first_name}`, `{last_name}`, `{full_name}`, `{phone}`, `{custom.x}`. Includes a live preview. |
| SMS length / segment counter | Studio and API | Uses the GSM-7 and Unicode rules: 160/153 and 70/67 characters per segment; `€ [ ] { }` and similar characters count double. |
| Personalised campaigns | `POST /api/v1/sms/campaigns` | Sends to groups and/or contacts, optionally from a template. Each recipient gets their own text. Duplicates and opted-out numbers are removed. |
| Scheduled and repeating campaigns | Scheduler worker | Repeats once, daily, weekly, every 2 weeks or monthly. Runs missed while the server was down are skipped rather than sent in a burst. Campaigns can be cancelled. |
| Birthday automation | Birthday worker, studio tab "Birthdays" | Sends daily at the chosen hour (GMT), **once per contact per day**, guaranteed by a database key. People born on 29 February are greeted on 28 February in non-leap years. |
| One-click unsubscribe | Opt-out link, page `/u/<token>`, `POST /api/v1/public/unsubscribe` | The link is signed (HMAC), so a forged link is refused. No sign-in is needed. The contact is marked opted out and excluded from future sends. |
| Campaign reports + CSV | `GET …/report`, `…/report.csv`, studio tab "Reports" | Shows status totals, delivery and failure rates, top failure reasons and median delivery time. CSV cells are protected against spreadsheet formula injection. |
| Developer API keys | `/api/v1/developer/keys`, studio tab "Developer API" | A key is shown once and stored only as a SHA-256 hash. Scopes: `sms:send`, `sms:read`, `otp:send`, `otp:verify`. Keys can be revoked and show when they were last used. |
| Developer SMS API | `POST /api/v1/dev/sms/send`, `GET /api/v1/dev/sms/messages/{id}` | Bearer-key authentication. Accepts up to 1,000 numbers per call. Reports invalid and opted-out numbers back to the caller. |
| OTP API | `POST /api/v1/dev/otp/send`, `/verify` | Codes have 4–8 digits and expire after 1–15 minutes (default 6 digits, 5 minutes). See the protections below. |
| Dispatcher | Worker | Hands queued messages to the provider adapter. It marks messages "accepted" only, never "delivered". Delivered status comes only from carrier receipts. |

**OTP protections:**
- At most 5 attempts per code.
- At most 3 codes per number per 10 minutes, and 120 per key per minute.
- **The code is never stored in clear.** The database keeps an HMAC, and the stored SMS text is masked.
- Codes are compared in constant time and can be used once only.

## 3. Security and isolation
- The four new tenant tables (`sms_automations`, `sms_automation_runs`, `api_keys`, `otp_requests`) have row-level security. Database checks C1–C6 still pass.
- API-key lookup and public unsubscribe go through narrow `SECURITY DEFINER` functions (`api_key_identity`, `unsubscribe_contact`). Nothing else bypasses RLS.
- `/api/v1/dev/*` and `/api/v1/public/unsubscribe` are exempt from the cookie CSRF check. They use no cookies, and they authenticate with a bearer key or a signed token instead. Every other route still requires CSRF.
- Workers run in the API process (switch them off with `MESSAGING_WORKERS=false`). They use `FOR UPDATE SKIP LOCKED`, so several API replicas never double-send.

## 4. Verification (all run on 2026-11-30)
- **API tests: 89/89**. New tests:
  - `messaging.db.test.ts` (9): groups and isolation, templates/preview, personalised group send with opt-out link, unsubscribe and forged-link refusal, recurring schedule and cancel, birthday idempotency, API keys/scopes/revocation, OTP lifecycle and limits;
  - `messaging.test.ts` (5): number normalisation, segment maths, merge fields, token signing, next-run dates.
- **Browser (Chrome), new suite `messaging_flow.py`: 30/30**, covering:
  - CSV import → group → template with merge field → send → dispatcher → personalised text verified;
  - schedule weekly → cancel; report + CSV download; birthday automation;
  - API key → real API calls → revoke → 401;
  - unsubscribe page in a signed-out browser;
  - **axe WCAG 2.2 A/AA: 0 violations on all six studio tabs.**
- **Existing browser suites still pass:** auth 9/9, account security 18/18, compliance 11/11, and the full-workspace accessibility audit with 0 violations.
- **Defects found by these tests and fixed before release:**
  - After inserting a merge field, the text cursor could jump back mid-typing.
  - A success message appeared before the list refreshed.
  - The preview caption contrast was 4.44:1 (now above 4.5:1).
  - Code samples were not reachable by keyboard.

## 5. Not included (needs outside accounts or contracts)
- **Real SMS delivery:** a carrier or aggregator account plus adapter credentials. The adapter slot exists in `messaging.ts`.
- **Voice SMS / text-to-speech, WhatsApp, USSD, email marketing:** these need provider contracts.
- **Mobile-money wallet top-up:** needs a payment gateway merchant account.
- **Sender-ID approval by networks:** it is still approved inside the platform. Real approval comes from the carriers and the NCA process.
