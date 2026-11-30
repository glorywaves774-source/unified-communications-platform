# M7 Release Verification

- [x] Added migration `007_contact_centre_agent_workspace.sql` and registered it in the migration runner.
- [x] Added tenant-scoped queue, agent, presence, interaction, assignment, event-history and summary API routes.
- [x] Added contact-centre permissions and role mappings.
- [x] Added Contact Centre & Agent Workspace portal panel.
- [x] Updated API health stage and API version to `0.8.0`.
- [x] Reviewed migration/table references and route registration in source.
- [ ] PostgreSQL migration execution: not run in this packaging environment.
- [ ] API test suite and TypeScript build: not run; dependencies and a live PostgreSQL service were not provisioned.
- [ ] Browser interaction/accessibility tests: not run.

This is a source-reviewed milestone package, not a claim of production readiness. Live telephony, ACD execution, real-time events and provider integrations are not included.
