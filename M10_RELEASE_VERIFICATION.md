# M10 release verification

- [x] Migration `010_reseller_white_label.sql` created and registered after migrations 001–009.
- [x] Reseller application, review, customer, pricing, branding and summary routes added.
- [x] Reseller customer reads/writes are scoped to the authenticated reseller tenant.
- [x] Customer creation requires an existing active user and approved reseller status.
- [x] Pricing validation rejects unsupported services, invalid minor-unit amounts and customer prices below upstream cost.
- [x] Platform Owner-only reseller review endpoint.
- [x] Audit events added for application, review, customer creation, pricing and branding changes.
- [x] Portal reseller workspace added.
- [x] ZIP archive integrity checked after packaging.

## Not verified in this environment
- PostgreSQL migration execution and database integration tests.
- Full TypeScript build, automated API tests and browser interaction tests.
- Live price-rule integration with the usage rating/ledger pipeline.
- Wallet transfers, sub-reseller hierarchy, invoices/statements and domain activation.

This is an incremental development release, not a production launch certification.
