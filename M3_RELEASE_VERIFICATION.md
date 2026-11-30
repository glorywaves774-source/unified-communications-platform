# M3 Release Verification

## Release

`Unified_Communications_Stage_04_M3_Wallet_Billing.zip`

Version: `0.4.0`

## Implemented

- Tenant wallet creation and backfill.
- Double-entry ledger accounts, journal entries and journal lines.
- Payment intents with tenant-scoped idempotency keys.
- Payment provider reconciliation with amount/currency matching.
- Wallet funding only after successful reconciliation.
- Usage records with configured tariff lookup.
- Atomic usage billing and balance checks.
- Pricing plan assignment and tariff model.
- Billing summary, wallet statement, payments and usage endpoints.
- Aurora UI wallet and billing experience.

## Financial integrity rules

- No negative wallet unless explicitly configured in future billing configuration.
- No duplicate payment intent for the same tenant/idempotency key.
- No duplicate provider reconciliation reference.
- Payment intents remain `pending` until provider confirmation is reconciled.
- Journal entries must balance through equal debit and credit lines.
- Usage billing occurs in the same database transaction as its journal entry.
- Telecom prices are not invented; commercial tariffs must be configured from approved provider pricing.

## Required Windows 11 verification

```powershell
Copy-Item .env.example .env
docker compose up -d postgres redis
npm install
npm run db:migrate
npm run typecheck
npm test
npm run build
npm run dev
```

Then verify:

1. Register a new organisation.
2. Confirm a wallet is created automatically.
3. Sign in and confirm the wallet endpoint is tenant-scoped.
4. Create a payment intent with an `Idempotency-Key`.
5. Repeat the same idempotency key and confirm the original intent is returned.
6. Confirm the payment remains pending.
7. Reconcile only against a real provider confirmation/reference in the configured test environment.
8. Confirm the wallet balance increases only after successful reconciliation.
9. Configure a real approved tariff and create usage.
10. Confirm usage is billed atomically and wallet balance decreases.
11. Attempt usage above the available balance and confirm HTTP 402 with no ledger mutation.
12. Switch organisation and confirm wallet/billing data changes to the active tenant.
13. Attempt cross-tenant access and confirm denial.
14. Review journal entries and verify debit totals equal credit totals.

## Not claimed

- No live Paystack, Hubtel, Mobile Money, card, bank or other payment gateway connection is claimed.
- No live telecom provider connection is claimed.
- No commercial telecom price is claimed.
- No regulatory approval is claimed.
- Runtime tests are not claimed until executed in an environment with Node dependencies and PostgreSQL/Docker available.
