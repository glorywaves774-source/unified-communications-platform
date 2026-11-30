# M11 Candidate v12 – Local execution guide

## Purpose
Candidate v12 tightens the local Windows execution runner. It adds an explicit npm registry connectivity check, bounded npm fetch retry/timeout settings, lockfile structure validation, and a machine-readable JSON summary alongside the PowerShell transcript.

## Run
From the extracted UCP repository root in a disposable test checkout:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-m11-local-gates.ps1
```

The runner executes these steps in order and stops at the first failure:

1. Node and npm version capture.
2. npm registry connectivity (`npm ping`).
3. Real lockfile generation (`npm install --package-lock-only`).
4. Structural validation of the generated npm workspace lockfile.
5. Clean dependency installation (`npm ci`).
6. Root type-check command.
7. Root test command.
8. Root production build command.

## Evidence to return
Upload all of the following from `tests/m11-final-gate/local-evidence/`:

- `local-gates-<timestamp>.log`
- `local-gates-<timestamp>-summary.json`
- Root `package-lock.json`

Do not upload `.env` files, API keys, database passwords, JWT secrets, or other credentials. Review logs for accidental secrets before sharing.

## Interpreting results
- `PASSED` means only the local dependency/typecheck/test/build sequence completed successfully in that environment.
- `BLOCKED_OR_FAILED` means the sequence stopped. The summary identifies the gates that ran and their exit codes.
- A registry connectivity failure is an environment/network blocker; it is not evidence that application code passed or failed.
- A successful local run does not pass PostgreSQL migration/RLS tests, browser security tests, multi-instance rate-limit tests, backup/restore drills, external monitoring, accessibility, load/failover, or independent penetration testing.

M11 remains OPEN until every required final-gate item has independently verified evidence and authorized sign-off.
