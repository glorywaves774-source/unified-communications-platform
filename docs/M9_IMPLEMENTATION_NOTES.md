# M9 Implementation Notes — IVR & Call Flows

## Scope delivered

- Tenant-scoped IVR flow definitions and lifecycle states (`draft`, `published`, `archived`).
- Draft JSON definitions with a bounded node count and strict node/reference validation.
- Immutable, numbered published versions.
- Node foundations: `start`, `prompt`, `menu`, `queue`, `transfer`, `voicemail`, and `hangup`.
- DTMF menu mapping for digits `0–9`, `*`, and `#`.
- Deterministic simulation against the currently published version, with an execution record and per-node trace.
- IVR-specific RBAC permissions and audit events.
- Portal panel for flow creation, publishing and simulation.

## API

- `GET /api/v1/ivr/flows`
- `POST /api/v1/ivr/flows`
- `GET /api/v1/ivr/flows/:id`
- `PATCH /api/v1/ivr/flows/:id`
- `POST /api/v1/ivr/flows/:id/publish`
- `POST /api/v1/ivr/flows/:id/simulate`
- `GET /api/v1/ivr/executions`

A definition has `startNodeId` and a `nodes` array. Each node has a unique `id` and supported `type`. Menu nodes provide an `options` object mapping a single DTMF symbol to a target node ID. Optional `nextNodeId` and `timeoutNextNodeId` references must resolve to nodes in the same definition.

## Execution boundary

Simulation consumes supplied DTMF digits and records a deterministic trace. Queue and transfer nodes are represented as handoff outcomes only. Prompt and voicemail nodes record intent only. There is no live call origination, SIP media, DTMF collection from a carrier, audio playback, live queue transfer, or voicemail recording in this milestone. Do not present simulation output as a real call result.

## Security and tenancy

Every flow, version, execution and execution step is scoped to the authenticated tenant. Flow publishing and simulation have separate permissions. Important operations emit audit events. Published versions are immutable snapshots.

## Operational follow-ups

Before production telephony use, add a carrier/media adapter, signed provider callbacks, secure prompt asset storage, real DTMF event handling, call-state reconciliation, worker execution, idempotency, rate limits, abuse controls and integration tests against a staging SIP/carrier environment.
