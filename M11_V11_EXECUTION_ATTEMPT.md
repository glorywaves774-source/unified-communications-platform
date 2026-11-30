# M11 Candidate v11 – Local execution attempt

Date: 2026-11-30

## Purpose
Prepare and attempt the first executable M11 gates (G01-G03) using the v10 acceptance candidate.

## Environment observed in the build workspace
- Node.js: v22.16.0
- npm: 10.9.2
- npm registry configured as `https://registry.npmjs.org/`
- Docker CLI: unavailable
- PostgreSQL `psql` CLI: unavailable

## Execution outcome
- Attempted `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` from the project root with a 90-second execution limit.
- The command did not complete within the execution window. No lockfile was generated or accepted as valid evidence.
- `npm ci`, typecheck, tests, and production build were not run because the dependency/lockfile gate did not complete.
- PostgreSQL migration/RLS/role tests remain blocked because Docker and `psql` are unavailable in this workspace.

## Added for the next execution
`scripts/run-m11-local-gates.ps1` runs the lockfile generation, clean install, typecheck, API tests, and production build sequentially on Windows PowerShell. It records a transcript under `tests/m11-final-gate/local-evidence/` and stops at the first failed gate. Run it from the repository root in a disposable test checkout with working npm registry access.

## Status
G01-G03: BLOCKED / NOT PASSED. This is an environment limitation, not a pass or a product failure determination. No production approval is granted. Do not create or hand-write a package lockfile. Review and commit the generated `package-lock.json` only after a successful registry-backed generation and clean `npm ci`.
