# M9 Release Verification

## Completed static checks

- [x] Migration `009_ivr_call_flows.sql` added and registered after migrations 001–008.
- [x] IVR tables, indexes, permissions and role mappings included.
- [x] API routes added for flow CRUD, publish, simulation and execution history.
- [x] Tenant ID is applied to flow and execution reads/writes.
- [x] Flow definitions validate unique node IDs, supported node types, start-node type and graph references.
- [x] Published versions are stored as immutable snapshots.
- [x] Simulation writes execution and per-node trace records.
- [x] UI panel added for starter flow creation, publishing and DTMF simulation.
- [x] API and workspace version labels advanced to 1.0.0.
- [x] ZIP archive integrity checked after packaging.

## Not verified in this environment

- [ ] PostgreSQL migration execution against a live database.
- [ ] API TypeScript build and full test suite.
- [ ] Web TypeScript/Vite production build.
- [ ] Browser interaction and responsive QA.
- [ ] Carrier/SIP integration, real media, audio playback and live IVR execution.

No production readiness or live telecom connectivity is claimed. M9 is an IVR configuration, versioning and simulation foundation.
