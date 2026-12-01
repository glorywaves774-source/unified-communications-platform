# Candidate v19 report: virtual numbers

**Package:** `Unified_Communications_Stage_12_M11_Virtual_Numbers_Candidate_v19.zip` · **Version:** 1.8.0 · **Date:** 2026-12-01
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.** Real numbers need allocations from the networks or the NCA (new compliance item **NCA-NUMBER-ASSIGNMENT**).

Evidence is in `tests/v19-evidence/`.

## 1. What customers get (menu: **Virtual numbers**)
- **Get a number:**
  - Search the pool by type (city landline, toll-free 0800, mobile range, national), region, calls/texts and digits.
  - The price is shown before renting: setup plus first month, then monthly.
  - Renting needs a stated purpose and a lawful-use declaration, and is paid from the wallet. With too little balance, the customer gets a clear message showing the amount needed and their balance.
- **Call handling:**
  - Opening hours in Ghana time: days, opening and closing times, or 24/7.
  - A separate action for *open* and *closed*:
    - ring a phone;
    - play an IVR menu (published flows);
    - send to a contact-centre queue;
    - take a voicemail;
    - play a message and hang up.
  - A custom message for callers, and optional call recording (with a consent reminder).
- **Test a call** "right now" or "tonight at 9pm" shows exactly what would happen. Tests and real calls appear under **Recent calls**.
- **Texts:** an SMS-capable number is automatically added as the organisation's dedicated number for two-way SMS. Texts land in the inbox, and keywords and STOP/START work.
- **Release:** the customer types the number to confirm. It then rests for 30 days before anyone else can rent it.
- **Billing:** renewal is automatic each month from the wallet.
  - Short balance → the number is **suspended**. Calls are answered "not in service", and renewal is retried hourly.
  - **Released** after 7 days suspended.

## 2. What the Platform Owner gets (menu: **Number pool**)
- Add numbers in bulk (one per line; local `030…`/`0800…` or `+233…` format). Each batch records its type, region, calls/texts, the **source** (carrier or NCA allocation reference, required for real numbers) and prices.
- Totals for Available, Rented, Resting (30 days) and Retired, with who rents each number.
- Retire a number, or make it available again. A number someone is renting cannot be pulled away.
- Customers can never see which organisation rents a number.

## 3. Connecting real numbers
When MTN, Telecel or another carrier routes a number to the platform:
- **Incoming call:** `POST /api/v1/webhooks/voice-inbound/{provider}` with `{callId, from, to}`. It returns the instruction, for example `{"action":"forward","to":"+233…","record":false}`, `{"action":"voicemail","say":"…","record":true}`, or `{action:"ivr", flowId}` / `{action:"queue", queueId}`.
- **Call progress:** `POST /api/v1/webhooks/voice-status/{provider}` with `{callId, status, durationSeconds, recordingUrl?}`.
- **Texts:** the existing `POST /api/v1/webhooks/sms-inbound/{provider}`.

All of these require the `X-Webhook-Secret` header (`PROVIDER_WEBHOOK_SECRET`).

## 4. Preview
- `PREVIEW_TEST_NUMBERS=true` adds eight free **TEST** numbers (Accra 030 000 0101–0104 with calls and texts, Kumasi-region 032 000 0101–0102, toll-free 0800 000 101–102). They are labelled TEST and are not connected to any network.
- The setting is ignored in production. No real numbers are seeded.

## 5. Security
- Migration `020_virtual_numbers.sql` adds `number_inventory` (platform-owned, with no tenant column; customers only ever receive available-number fields) and `tenant_numbers` (row-level security). C1–C6 pass.
- Two narrow `SECURITY DEFINER` lookups route carrier traffic: `virtual_number_route` and `voice_call_for_provider_id`.
- A partial unique index stops a number being rented twice. The number row is locked while it is rented.
- Rentals and renewals are charged through the same double-entry ledger as other usage (`usage_records.service = 'numbers'`).

## 6. Verification (2026-12-01)
- **API tests: 117/117.** New:
  - `numbers.db.test.ts` (6): owner-only pool, source required, search fields, purpose/declaration, wallet charge, 402, SMS routing on the number, call settings validation, business-hours routing, the webhook secret, the call log, tenant isolation, renew/suspend/recover/release, quarantine → available;
  - `numbers.test.ts` (4): hours, routing, month ends.
- **Browser (Chrome):**
  - new `numbers_flow.py` **15/15**;
  - all earlier suites re-run and passing;
  - axe WCAG 2.2 A/AA: 0 violations on both new screens and mobile.
- **Fixed during this work:**
  - The renewal job did not apply the database security context to the pool it was given.
  - Checkboxes outside the SMS studio rendered as large boxes. They are now styled across the whole workspace, which also fixes Payments and Two-way SMS.

## 7. Update v19.1 (1.8.1): look, motion and spatial UI
- **Palette:**
  - ice white `#F2F8F9` for backgrounds;
  - deep teal `#0B4F5C` for text, buttons, menu and links;
  - soft peach `#F7C4A5` for heading highlights, the active menu marker, the user badge and notices.
  - Body text is `#0F2E34` and secondary text `#4F6970`, with every screen contrast-checked.
- **Motion:** the home page builds in, the orbit turns, nodes float, and sections glide in on scroll. Inside the app, screens slide in, tiles cascade, charts grow, and confirmations pop.
- **Spatial UI:** frosted glass in layers with depth shadows. Cards tilt towards the mouse (not on touch screens), the orbit moves with parallax, and the side menu and top bar float above the page.
- **Accessibility:** with the device's "reduce motion" setting on, nothing moves and every section is visible at once (tested). A 10px sideways scroll on phones was fixed.
- **Verification:** all browser suites pass (workspace 38/38 now includes the motion on/off checks). The accessibility scan shows 0 violations across 16 views after entrance animations settle.

