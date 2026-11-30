# Candidate v14: Account Security (G09) Report

**Package:** `Unified_Communications_Stage_12_M11_Account_Security_Candidate_v14.zip` · **Version:** 1.3.0 · **Date:** 2026-11-30
**Decision:** **M11 remains OPEN. NOT APPROVED FOR PRODUCTION.** G09 is now implemented and verified locally. G08, G11, G12, G13 and G14 remain open.

v14 builds on v13 (`V13_VERIFICATION_REPORT.md`) and keeps all v13 behaviour and tests.

## 1. What v14 adds

### Email verification
- Registration sends a verification email with a single-use link that expires in 24 hours.
- Until the address is verified, the account can only view its profile, list its organisations, view or revoke its sessions, resend the email and sign out. Every other API call returns `403 email_verification_required`, and the portal hides the workspace panels.
- Resending a link invalidates the previous one, and resends are limited to 5 per hour.
- The link carries an email binding: if the account's address changed after the link was sent, the link no longer works.
- Production refuses to start if verification is switched off.

### Password reset (forgotten password)
- The forgot-password request returns the same response and status whether or not the account exists, so attackers can't use it to discover registered emails. The unknown-address path also performs comparable work to reduce timing differences.
- Reset links are single-use and expire after 30 minutes. Only the newest link works.
- Limits: 3 reset emails per address per hour, and 20 requests per IP address per 15 minutes.
- A successful reset revokes **every** session and any pending MFA sign-in challenge, clears any lockout, and sends a "password changed" email.
- **A reset never bypasses two-step sign-in.** Completing a reset also verifies the email address, because it proves control of the mailbox.

### Password change (signed in)
- Requires the current password, signs out all other sessions, keeps the current one, and sends a notification email.

### Two-step sign-in (TOTP authenticator apps)
- This is the standard RFC 6238 method (6 digits, 30-second steps, HMAC-SHA1), compatible with Google Authenticator, Microsoft Authenticator, 1Password and similar apps. It is implemented with Node's built-in crypto (no extra dependency) and tested against the official RFC test vectors.
- **Enrolment:** confirm the password → scan the QR code or type the key → enter a code to activate. Ten recovery codes are shown **once**, with a download option.
- **Sign-in:** a correct password alone issues **no session**. It returns a 5-minute, single-use challenge, which locks after 5 wrong codes.
- **Replay protection:** a code's time step can be used only once.
- **Storage:** authenticator secrets are encrypted with AES-256-GCM, using a key that lives outside the database (`MFA_ENCRYPTION_KEY`) and bound to the user ID. Recovery codes and all link tokens are stored only as SHA-256 hashes.
- Each recovery code works once, and using one triggers an email. Recovery codes can be regenerated, which invalidates the old set.
- Turning two-step sign-in off requires the password plus a current code or a recovery code.
- Enabling, disabling and recovery-code use send notification emails. All security events are written to the append-only audit log.

### Email delivery adapter
- `EMAIL_TRANSPORT=outbox` (local and tests): messages go to the `email_outbox` table, and in development they are also printed in the API console. **No real email is sent.**
- `EMAIL_TRANSPORT=smtp`: real delivery through any authorised SMTP provider. Only metadata is recorded, never the message body with its link.
- **Production refuses `outbox`** and also requires `SMTP_HOST`, `EMAIL_FROM`, an https `APP_BASE_URL` and `MFA_ENCRYPTION_KEY`.

### Other
- New migration `016_account_security.sql`.
- The portal page sets a no-referrer policy, and the portal removes single-use tokens from the address bar as soon as it reads them.
- Dependencies: nodemailer 10 (version 6 had published advisories), Vitest 2 → 5, and qrcode. **`npm audit`: 0 vulnerabilities** (v13 had 6 in dev tooling).

## 2. Verification results
The authoritative run used a clean copy of the package and a fresh PostgreSQL 16 cluster provisioned like the docker container. Evidence is in `tests/v14-evidence/`.

| Step | Result |
|---|---|
| `npm ci` / `npm audit` | PASS / **0 vulnerabilities** |
| `npm run typecheck` | PASS |
| `npm run db:setup` | 16/16 migrations, re-run safe; checks C1–C6 PASS |
| C7 audit-as-owner check | PASS |
| `npm test` | **61/61 PASS**: 14 API, 12 crypto, 4 SMTP adapter, 13 v13 integration, 18 G09 integration |
| `npm run build` | PASS |
| Backup and restore drill | PASS: 68/68 tables identical, and a verified user logs in against the restored DB |
| Chrome: v13 auth flow | 9/9 PASS |
| Chrome: v14 account-security flow | **18/18 PASS** |
| Upgrade path | Migration 016 applied on top of a populated v13 database with no errors |

### What the G09 tests prove (selection)
- Unverified accounts are blocked from the workspace. Links work once, expired or forged tokens fail, and resending invalidates the old link.
- Plaintext tokens, recovery codes and TOTP secrets are absent from the database. This was checked directly against the stored rows.
- Forgot-password responses are identical for known and unknown addresses, and the per-address email cap holds.
- A reset revokes the old sessions, the old password stops working and the new one works. A used reset link fails, as does an expired one.
- The password step alone sets no cookies. A wrong code reduces the remaining attempts. A challenge can't be reused, codes can't be replayed, and a challenge locks after 5 failures even if the 6th code is correct. Expired challenges fail.
- Recovery codes are single-use and case-insensitive. Regenerating them kills the old set. Disabling MFA needs the password plus a second factor.
- A password reset does not bypass MFA. Audit events are recorded.
- The SMTP adapter delivers to a real local SMTP server, keeps the body out of the database, and surfaces provider rejections as errors. The production guards refuse unsafe configuration.

### Mutation check (do the tests catch broken security?)
Each of these controls was deliberately removed, one at a time, and the suite **failed every time**:
- TOTP replay protection
- the MFA attempt limit
- unverified-email enforcement
- session revocation on password reset

The code was restored afterwards.

## 3. Operating notes
- **Local verification links:** with `npm run dev`, the verification and reset emails are printed in the `[API]` console output. Copy the link into the browser.
- **Upgrading a v13 database:** existing accounts have no verified address. After signing in they see "Verify your email address" and can use **Resend email**, then copy the link from the API console.
- **`MFA_ENCRYPTION_KEY`:** generate it once per environment, store it in your secret manager, and back it up separately from the database. If it is lost, every enrolled authenticator stops working and those users must use recovery codes. There is no administrator MFA reset yet (see §4).
- **Production email:** set `EMAIL_TRANSPORT=smtp` and the `SMTP_*` / `EMAIL_FROM` values for an authorised provider. Configure SPF, DKIM and DMARC for the sending domain. No provider was connected or tested in v14 beyond the local SMTP test server.

## 4. Known limitations (honest)
- **No administrator-assisted MFA reset** for a user who has lost both the authenticator and every recovery code. This needs a documented identity-verification procedure before it is built.
- No WebAuthn/passkeys or SMS OTP as second factors. SMS OTP should wait until a real SMS provider is integrated.
- Registration still returns `409` for an already-registered email, so the sign-up form, unlike forgot-password, can reveal that an account exists. Removing that requires changing the sign-up flow to "check your email"; this is tracked.
- No real email provider was tested. Deliverability and the SPF, DKIM and DMARC records remain to be done.
- Login lockout (10 failures, 15 minutes) and the MFA challenge limits have not been load-tested.
- The Windows PowerShell runner and GitHub Actions workflow have still not been run on their own platforms. They need no changes for v14.
