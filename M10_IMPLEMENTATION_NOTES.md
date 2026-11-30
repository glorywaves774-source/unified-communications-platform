# M10 implementation notes — Reseller and white-label

## Delivered foundation
- Reseller account application keyed to the organisation tenant.
- Platform Owner review endpoint supporting active, rejected and suspended states.
- Customer tenant creation for an already registered active user, with a reseller-to-customer relationship record.
- Reseller-scoped customer listing and tenant-isolated queries.
- Service price rules for SMS, voice, voice broadcast and OTP; monetary values use integer minor units and enforce customer price >= upstream cost.
- White-label metadata: brand name, HTTPS logo URL, support email and custom domain.
- Summary endpoint, RBAC permissions, audit events and portal controls.

## Important boundaries
- Price rules are stored but are not yet consumed by usage rating, wallet deductions or invoices.
- Customer onboarding does not create a new user or send an invitation; the owner must already exist.
- The custom domain is metadata only. Domain ownership verification, DNS, certificate issuance and routing are not implemented.
- The logo URL is validated for HTTPS but remote content is not fetched or verified.
- Reseller wallet transfers, sub-reseller hierarchy, reseller API keys, invoice/statement generation and margin reporting remain unimplemented.
- The platform owner remains responsible for wholesale pricing and reseller approval. No direct carrier relationship or delivery claim is implied.

## Migration
`database/migrations/010_reseller_white_label.sql`

## API
See the M10 API routes in README.md. All reseller customer and pricing queries are scoped by the authenticated active reseller tenant.
