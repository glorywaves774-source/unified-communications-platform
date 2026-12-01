# Candidate v18 report: the workspace app, two-way SMS, USSD and payment collection

**Package:** `Unified_Communications_Stage_12_M11_Workspace_USSD_Payments_Candidate_v18.zip` · **Version:** 1.7.0 · **Date:** 2026-12-01
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.** The owner has said the platform will not be used until the documents and permissions are in place.

Evidence is in `tests/v18-evidence/`.

## 1. Sign-in problem fixed
**Problem:** on the online preview, new accounts stopped at "Verify your email address". No email service is connected there, so the confirmation email could never arrive, and the account could never get into the platform.

**Fix:**
- A public `GET /api/v1/auth/config` endpoint tells the portal whether email confirmation is required and whether real email is connected.
- The preview runs with `REQUIRE_EMAIL_VERIFICATION=false`, so accounts open immediately. A **preview-mode banner** says so on every screen.
  - Production still **refuses to start** with confirmation switched off (existing check in `email.ts`).
  - Local development keeps confirmation on.
- When an email service is connected (`EMAIL_TRANSPORT=smtp`), set the flag back to `true`.

## 2. A real application after sign-in
Before, signing in showed a message on the marketing page, with every feature stacked below it. Now:
- **Signed-out visitors** see the website.
- **Signed-in users** go straight to an **application**: a side menu, a top bar (organisation switcher, initials), and one screen per area:
  - Dashboard;
  - Bulk SMS;
  - Inbox & keywords;
  - USSD apps;
  - Payments;
  - Voice & IVR;
  - Contact centre;
  - Wallet & billing;
  - Reseller;
  - Settings & security;
  - Compliance (Platform Owner only).
- The **Dashboard** shows a greeting, six summary tiles, a **6-step getting-started checklist** and recent activity.
- Addresses work per screen (`#/payments`) and survive a page refresh.
- On phones, a menu button opens the navigation.
- A one-time confirmation message appears after following an email link (for example "Email address verified").

## 3. New features, modelled on Hubtel

| Feature | What it does |
|---|---|
| **Two-way SMS** | You register your short codes or numbers, either dedicated or shared. Keywords (e.g. JOIN, PRICE) trigger one of three actions: an automatic reply, adding the texter to a group, or sending the message to the inbox. **STOP / END / UNSUBSCRIBE / OPTOUT** and **START** work for every organisation and confirm by SMS; someone who sent STOP is not re-added by a later JOIN. Your inbox has unread counts and replies, and a simulator lets you test keywords without a phone. On a shared short code, messages route to an organisation by keyword. |
| **Programmable USSD** | A visual builder lays out the screens (menu, question, payment, final message) in the order a caller meets them. Validation enforces the ~182-character USSD screen limit and checks for missing links. Answers are checked (amount, number, phone, text), and a caller who makes three invalid entries is ended politely. A **payment screen** starts a mobile-money prompt. A phone simulator lets you test, and you can publish or pause the app. Only one live app may use a USSD code. |
| **Invoices** | Numbered invoices (INV-00001) with an optional due date and **instalments** with a smallest amount. Each invoice can be texted to the customer with its pay link and has a QR code. It can be cancelled, and it shows as paid, part paid or unpaid. Overpayment is prevented, and only one prompt can wait per invoice. |
| **Payment links** | Links with a fixed amount or an amount the payer chooses. Each has a QR code and can be switched on or off, and shows how many payments it received and the total collected. |
| **Public pay page** `/pay/<code>` | No sign-in needed. It works on a phone. The network is detected from the number (MTN 024/025/053/054/055/059, Telecel 020/050, AirtelTigo 026/027/056/057) and can be changed by the payer. The page updates itself when the payment completes. |
| **SMS receipts** | Every successful payment queues a receipt SMS from your approved sender ID. |
| **Insights** | Shows the amount collected, success rate, last 14 days, totals by network, top customers (phone numbers masked), returning customers, and outstanding and overdue invoices. |

## 4. What is real and what is test mode
- **Short codes, USSD codes and SMS routes** need the networks (MTN, Telecel, AirtelTigo) or an aggregator to route traffic to `POST /api/v1/webhooks/{sms-inbound|ussd|payments}/{provider}`. Every provider callback must carry the `X-Webhook-Secret` header (`PROVIDER_WEBHOOK_SECRET`, 24+ characters). Without the secret, callbacks are refused with 503.
- **Mobile-money collection is in test mode** (`COLLECTIONS_PROVIDER=mock`). No money moves. Payments wait until either:
  - the provider's signed callback arrives; or
  - in test mode only, you press "Test: approve / decline".

  A real collection adapter needs a licensed partner. A new launch-blocking compliance item, **BOG-PAYMENT-COLLECTION**, records that the Bank of Ghana position must be confirmed first.
- The new provider webhooks are exempt from cookie CSRF because they use the shared secret instead. The public pay endpoints are exempt because they use no cookies, and they are rate-limited per IP and per phone number.

## 5. Security
- Migration `019_two_way_ussd_collections.sql` adds eight tenant tables, all under row-level security. Database checks C1–C6 pass.
- Inbound traffic is routed before the organisation is known, through four narrow `SECURITY DEFINER` functions that return only routing keys: `route_inbound_sms`, `ussd_app_for_code`, `payment_target` and `collection_for_reference`.
- Provider callbacks are idempotent: a second callback for the same payment changes nothing. They must name the provider that issued the payment.
- A payment reference cannot be looked up through another organisation's pay page.

## 6. Verification (2026-12-01)
- **API tests: 107/107.** New:
  - `engagement.db.test.ts` (11): keywords, STOP/START, shared-code routing, inbox reply, USSD build/simulate/live webhook/code uniqueness, invoices with instalments, the pay page, signed callbacks, idempotency, links, insights and tenant isolation;
  - `engagement.test.ts` (5);
  - 2 in `app.test.ts`.
- **Browser (Chrome):**
  - new `workspace_flow.py` **35/35**, run in preview mode: sign-up straight to the dashboard → keywords → USSD builder → simulator payment → invoice → customer pays on the public page → page updates to "Payment received" → insights → sign out and back in → mobile menu;
  - existing suites updated for the new app and passing: messaging 30/30, account security 18/18, compliance 11/11, auth 9/9;
  - **axe WCAG 2.2 A/AA: 0 violations** on all 10 workspace screens, the pay page, mobile and signed-out views.
- **Defects found and fixed during this work:**
  - The USSD builder showed screens in database-key order, so edits could land on the wrong screen.
  - A one-time message was lost under React's development double render.
  - Two SQL aliases (`returning`, `day`) were reserved words.

## 7. Next steps that need you
1. **Email:** sign up with an email service (for example Resend, Postmark or Amazon SES). Then set `EMAIL_TRANSPORT=smtp` and the `SMTP_*` settings, and set `REQUIRE_EMAIL_VERIFICATION` back to `true`.
2. **MTN and Telecel:** ask for bulk SMS sender-ID registration, a short code, and a USSD code. Give them the webhook URLs above and your webhook secret.
3. **Payments:** use a licensed collection partner, or confirm your position with the Bank of Ghana. Then add the real adapter.
