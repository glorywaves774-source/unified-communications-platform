# M8 — Omnichannel Customer Threads

## Scope delivered
- Tenant-scoped customer profiles and channel identities for SMS, voice, WhatsApp, email and web chat.
- Unified conversations with channel, direction, subject, priority, status and optional organisation-member assignment.
- Message history with inbound/outbound/system direction and lifecycle status fields.
- Conversation event history, audit records, summary endpoint and portal inbox.
- Customer search, customer creation, conversation creation, thread retrieval, reply recording and conversation status/priority/assignee updates.

## API
- `GET/POST /api/v1/omnichannel/customers`
- `GET/POST /api/v1/omnichannel/conversations`
- `GET /api/v1/omnichannel/conversations/:id/messages`
- `POST /api/v1/omnichannel/conversations/:id/messages`
- `PATCH /api/v1/omnichannel/conversations/:id`
- `GET /api/v1/omnichannel/summary`

All routes require authentication, permission checks and an active tenant. Customer and conversation lookups are tenant-filtered. User-supplied message text is stored as content and is not executed.

## Delivery boundary
This milestone creates a shared customer and thread record. Outbound replies are recorded with `recorded` status and explicitly return `delivery: not_submitted`. No SMS, WhatsApp, email or voice provider submission is claimed. Inbound provider webhooks, identity verification/merging, attachments, real-time updates and channel delivery receipts remain future work.

## Migration
`008_omnichannel_customer_threads.sql` creates customer, channel identity, conversation, message and event tables and adds `omni:*` permissions. The migration runner applies it after M7.

## Known inherited correction
The M7 claim-interaction query contained a malformed TypeScript string around its SQL status literals. It has been corrected in this release so the API source can be parsed correctly.
