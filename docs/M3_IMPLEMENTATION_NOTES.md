# M3 Implementation Notes

M3 extends the M2 authentication and tenant foundation with a shared wallet and billing core.

## Ledger model

Customer prepaid balances are represented as liability ledger accounts. Funding credits the customer wallet liability and debits a system payment-clearing asset account. Communication usage debits the wallet liability and credits a system service-revenue account. This preserves balanced double-entry treatment without pretending that a payment gateway is connected.

## Payment lifecycle

`pending -> succeeded` only through the reconciliation endpoint after a provider reference and matching amount/currency are supplied. The API intentionally does not call a fake provider or mark payments successful on intent creation.

## Pricing

A standard Ghana pricing plan is provisioned as an empty configuration container. No telecom tariff is invented. Usage billing refuses to proceed when a current approved rate is absent or zero.

## Tenant isolation

All wallet, payment, pricing and usage queries derive tenant scope from the authenticated server-side session. Client-supplied tenant IDs are not trusted for ownership.

## Remaining work

- Live approved payment gateway adapters.
- Webhook signature verification and gateway reconciliation workers.
- Finance administration interface and controlled adjustments.
- Refund execution against live providers.
- Redis-backed rate limiting and queueing.
- MFA/email verification/password recovery.
- Production RLS and independent security assessment.
