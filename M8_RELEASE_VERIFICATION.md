# M8 Release Verification

- [x] Migration 008 added and registered in the migration runner.
- [x] Tenant-scoped customer and conversation query paths implemented.
- [x] Authentication and permission guards applied to M8 endpoints.
- [x] Customer creation, conversation creation, history retrieval, reply recording and status updates implemented.
- [x] Audit events included for customer/conversation/message mutations.
- [x] Portal customer and unified inbox workflows added.
- [x] External delivery explicitly disabled and disclosed.
- [x] ZIP archive integrity checked after packaging.
- [ ] PostgreSQL migration execution — not run in this environment.
- [ ] TypeScript build and automated tests — not run; dependencies were not installed in this environment.
- [ ] Browser/device QA — not run.

This is an implementation milestone, not a production-readiness certification. Before production, add provider webhooks with signature verification, real channel adapters, delivery-state reconciliation, message retention controls, PII redaction, attachment scanning, rate limits and load testing.
