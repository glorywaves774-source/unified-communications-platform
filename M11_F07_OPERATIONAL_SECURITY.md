# M11 F07 – Operational security controls and remaining launch gates

## Implemented in this candidate
- Authenticated users can list their own recent sessions at `GET /api/v1/auth/sessions` and revoke another one of their own sessions with `DELETE /api/v1/auth/sessions/:id`. The current session must be ended through logout. Results are limited to 100 newest sessions; audit event is written on successful revocation.
- `scripts/check-readiness.sh` checks `/health` and `/ready`; configure an external monitor to run it and alert on non-zero exit/HTTP failures.
- `scripts/backup-encrypted.sh` streams a PostgreSQL custom-format dump through age encryption. It requires an age recipient key and a protected backup directory.
- `scripts/restore-drill.sh` decrypts a backup and restores it into an explicitly supplied isolated database. It does not restore into a production database unless the operator incorrectly supplies that URL.
- Operational procedures and release gates are documented here.

## Mandatory environment controls
1. Store `DATABASE_URL`, `DATABASE_MIGRATION_URL`, JWT secrets, email-provider credentials, and age private identities in a secret manager. Never commit them or place them in logs.
2. Run API as the restricted `ucp_api` role; run migrations only with the separate migration identity described in `database/operations/`.
3. Run the readiness check from an external monitoring system at least once per minute; alert on failed health/readiness, elevated 5xx/429 rates, database connection exhaustion, disk pressure, backup age, and certificate expiry. The repository does not provision a monitoring vendor or alert destination.
4. Schedule encrypted backups at a recovery-point objective approved by the business. Keep at least one copy offsite and access-controlled; define retention and deletion policy. Keep the age private key separately from backup storage.
5. Perform a restore drill at least quarterly and after major schema changes, using an isolated database. Record duration, recovered timestamp, row-count/application checks, and operator sign-off.
6. Establish incident contacts, severity levels, customer notification obligations, evidence preservation, and a tested incident-response process before launch.

## Explicitly NOT implemented / not verified
- Email verification and password-reset flows are not available. `users.email_verified_at` exists but registration does not send or enforce a verification challenge. A production email provider, token lifecycle, abuse controls and delivery monitoring are still required.
- MFA enrollment, TOTP challenge, recovery codes and enforcement are not implemented. `users.mfa_enabled` is only a schema flag and must not be treated as proof that MFA works.
- Session inventory/revocation endpoints have been added, but browser UI, API integration tests and PostgreSQL-backed authorization tests remain pending.
- No monitoring vendor, alert routing, backup scheduler, retention automation, offsite replication, RPO/RTO commitment, restore drill or incident-response exercise has been configured or executed.
- Backup encryption script requires `age` and `pg_dump`; restore requires `age`, `pg_restore`, `psql`, and a disposable restore database. None of those operational drills are claimed complete here.

## F07 verification checklist
- [ ] Apply migrations and verify the session endpoints against PostgreSQL.
- [ ] Verify user A cannot list or revoke user B's sessions.
- [ ] Verify current-session revocation is rejected and logout invalidates it.
- [ ] Run backup, verify checksum, decrypt/restore into isolated database, and perform application smoke tests.
- [ ] Configure external monitoring and prove alert delivery by a controlled failure test.
- [ ] Implement and test email verification, password reset and MFA before production launch.
- [ ] Approve and document RPO/RTO, backup retention, incident response and customer notification procedures.
