# M4 SMS Engine — Implementation Notes

M4 extends the M3 wallet/billing foundation with a tenant-scoped SMS subsystem.

## Implemented

- SMS provider registry and adapter metadata.
- Local mock provider for development.
- Sender ID creation and submission workflow.
- Sender ID states: draft, submitted, under_review, approved, rejected, suspended.
- Contact creation and bulk JSON import.
- Consent status and opt-out protection.
- Contact groups schema.
- SMS templates schema.
- Campaign creation and recipient selection.
- Campaign queueing.
- Message lifecycle: Created → Queued → Submitted → Accepted → Delivered / Failed / Expired.
- Provider message IDs and delivery receipts.
- Provider webhook endpoint.
- Mock provider submission endpoint.
- Tenant-scoped SMS permissions and audit events.

## Important operational boundary

The mock provider is for local testing only. M4 does not claim live carrier connectivity or SMS delivery. A real provider adapter must be configured with approved credentials and its webhook signature/authentication rules before production use.

A message is never reported as `delivered` merely because the application accepted or queued it.
