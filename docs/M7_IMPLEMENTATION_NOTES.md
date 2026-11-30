# M7 Implementation Notes — Contact Centre & Agent Workspace

M7 introduces the contact-centre application layer over the existing identity, tenant, SMS and voice foundations.

## Data model
- `cc_queues`: tenant-owned queues, supported channel, routing strategy, status and wait threshold.
- `cc_agents`: tenant membership for agents, presence and concurrency ceiling.
- `cc_queue_agents`: queue membership and routing priority.
- `cc_interactions`: voice and digital interaction records, priority, assignment, lifecycle, disposition and notes.
- `cc_interaction_events`: append-only operational event history.

## API
- `GET/POST /api/v1/contact-centre/queues` — `cc:read` / `cc:manage`
- `GET /api/v1/contact-centre/agents` — `cc:read`
- `POST /api/v1/contact-centre/agents/me` — `cc:agent`
- `PATCH /api/v1/contact-centre/agents/me/presence` — `cc:agent`
- `POST /api/v1/contact-centre/queues/:id/agents` — `cc:manage`
- `POST /api/v1/contact-centre/queues/:id/join` — `cc:agent` (self-service queue membership)
- `POST /api/v1/contact-centre/interactions/:id/claim` — `cc:agent` (claim an available interaction in a joined queue)
- `GET/POST /api/v1/contact-centre/interactions` — `cc:read` / `cc:manage`
- `POST /api/v1/contact-centre/interactions/:id/assign` — `cc:manage`
- `PATCH /api/v1/contact-centre/interactions/:id` — `cc:agent` (only the assigned agent)
- `GET /api/v1/contact-centre/summary` — `cc:read`

All API queries scope tenant-owned records to the authenticated active organisation. Agent interaction updates are additionally scoped to the authenticated agent's own assignments.

## Operational boundaries
This milestone provides persisted workflow records and UI foundations. It does not provide a live ACD engine, SIP/media bridging, browser softphone, real-time WebSocket event delivery, predictive routing, skills-based matching execution, or actual carrier calls. Queue strategy is stored as configuration; execution workers and routing algorithms remain future work. No provider connectivity or SLA is claimed.
