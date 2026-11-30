import type express from 'express';
import type { Pool } from 'pg';
import { hashPassword, verifyPassword, writeAudit } from './auth.js';
import {
  base32Encode, decryptSecret, encryptSecret, newOpaqueToken, newRecoveryCodes, newTotpSecret,
  normaliseRecoveryCode, otpauthUri, sha256Hex, verifyTotp,
} from './account-crypto.js';
export { emailVerificationRequired, unverifiedAllowed } from './verification-policy.js';
import { appBaseUrl, brandName, createEmailSender, type EmailSender } from './email.js';

type Handler = (req: express.Request, res: express.Response) => Promise<any>;
export interface AccountSecurityDeps {
  db: Pool;
  asyncRoute: (fn: Handler) => express.RequestHandler;
  authenticate: express.RequestHandler;
  /** Creates a session, sets cookies and sends the standard login response. */
  completeLogin: (user: any, req: express.Request, res: express.Response, method: string) => Promise<void>;
  sendEmail?: EmailSender;
}

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;

const validPassword = (p: unknown): p is string => typeof p === 'string' && p.length >= 12 && p.length <= 128;
const GENERIC_FORGOT = { message: 'If an account exists for that address, a password reset link has been sent.' };

export interface AccountSecurityHooks {
  sendVerificationEmail: (user: { id: string; email: string; full_name: string }, req: express.Request) => Promise<void>;
  createMfaChallenge: (userId: string, req: express.Request) => Promise<string>;
}

export function mountAccountSecurity(app: express.Express, deps: AccountSecurityDeps): AccountSecurityHooks {
  const { db, asyncRoute, authenticate, completeLogin } = deps;
  const sendEmail = deps.sendEmail || createEmailSender(db);

  /** Shared PostgreSQL fixed-window counter (same table as the login/API limiters). */
  async function bucket(scope: string, identity: string, windowMs: number): Promise<number> {
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
    const key = `${scope}:${sha256Hex(identity)}:${windowStart}`;
    const r = await db.query(`INSERT INTO rate_limit_buckets(bucket_key,window_started_at,request_count,expires_at)
      VALUES($1,to_timestamp($2/1000.0),1,to_timestamp(($2+$3)/1000.0))
      ON CONFLICT(bucket_key) DO UPDATE SET request_count=rate_limit_buckets.request_count+1
      RETURNING request_count`, [key, windowStart, windowMs]);
    return Number(r.rows[0]?.request_count || 0);
  }
  const ip = (req: express.Request) => String(req.ip || req.socket.remoteAddress || 'unknown');

  async function issueToken(userId: string, email: string, purpose: 'email_verification' | 'password_reset', ttlMs: number, req: express.Request) {
    const token = newOpaqueToken();
    // Only the newest token of a purpose is valid.
    await db.query(`UPDATE user_action_tokens SET used_at=now() WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL`, [userId, purpose]);
    await db.query(`INSERT INTO user_action_tokens(user_id,purpose,token_hash,email,expires_at,requested_ip)
      VALUES($1,$2,$3,lower($4),$5,$6)`, [userId, purpose, sha256Hex(token), email, new Date(Date.now() + ttlMs), ip(req)]);
    return token;
  }

  /** Atomically consumes a valid token; returns the user row or null. */
  async function consumeToken(token: unknown, purpose: string) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const r = await db.query(`UPDATE user_action_tokens t SET used_at=now()
      FROM users u WHERE t.token_hash=$1 AND t.purpose=$2 AND t.used_at IS NULL AND t.expires_at>now()
        AND u.id=t.user_id AND lower(u.email)=t.email AND u.status='active'
      RETURNING u.*`, [sha256Hex(token), purpose]);
    return r.rows[0] || null;
  }

  async function sendVerification(user: { id: string; email: string; full_name: string }, req: express.Request) {
    const token = await issueToken(user.id, user.email, 'email_verification', EMAIL_VERIFICATION_TTL_MS, req);
    await sendEmail({
      to: user.email, purpose: 'email_verification',
      subject: `Verify your ${brandName()} email address`,
      text: `Hello ${user.full_name},\n\nConfirm your email address to activate your account:\n${appBaseUrl()}/?verify_email=${token}\n\nThis link expires in 24 hours and can be used once. If you did not create an account, ignore this email.`,
    });
  }
  async function notify(user: { email: string; full_name: string }, subject: string, body: string, purpose: string) {
    try {
      await sendEmail({ to: user.email, purpose, subject: `${brandName()}: ${subject}`,
        text: `Hello ${user.full_name},\n\n${body}\n\nIf this was not you, reset your password immediately and contact support.` });
    } catch (e) { console.error(`[email] ${purpose} notification failed`, (e as Error).message); }
  }

  /* ---------------- Email verification ---------------- */
  app.post('/api/v1/auth/email/verify', asyncRoute(async (req, res) => {
    if (await bucket('email-verify', ip(req), 15 * 60_000) > 30) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    const user = await consumeToken(req.body?.token, 'email_verification');
    if (!user) return res.status(400).json({ error: 'token_invalid', message: 'This verification link is invalid, expired or already used.' });
    await db.query(`UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()),updated_at=now() WHERE id=$1`, [user.id]);
    await writeAudit(db, user.id, null, 'auth.email.verified', 'user', user.id, req);
    res.json({ message: 'Email address verified.', emailVerified: true });
  }));

  app.post('/api/v1/auth/email/resend', authenticate, asyncRoute(async (req, res) => {
    const u = (await db.query('SELECT id,email,full_name,email_verified_at FROM users WHERE id=$1', [req.auth!.userId])).rows[0];
    if (u.email_verified_at) return res.json({ message: 'Email address is already verified.', emailVerified: true });
    if (await bucket('email-resend', u.id, 60 * 60_000) > 5) return res.status(429).json({ error: 'rate_limited', message: 'Too many verification emails requested. Try again later.' });
    await sendVerification(u, req);
    await writeAudit(db, u.id, req.auth!.tenantId, 'auth.email.verification_sent', 'user', u.id, req);
    res.status(202).json({ message: 'Verification email sent.' });
  }));

  /* ---------------- Password reset (unauthenticated) ---------------- */
  app.post('/api/v1/auth/password/forgot', asyncRoute(async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254) return res.status(400).json({ error: 'validation_error', message: 'A valid email address is required.' });
    const perIp = await bucket('pw-forgot-ip', ip(req), 15 * 60_000);
    const perEmail = await bucket('pw-forgot-email', email, 60 * 60_000);
    if (perIp > 20) return res.status(429).json({ error: 'rate_limited', message: 'Too many requests. Try again later.' });
    // Same response and similar work whether or not the account exists (no enumeration).
    const user = (await db.query(`SELECT id,email,full_name,status FROM users WHERE lower(email)=$1`, [email])).rows[0];
    if (user && user.status === 'active' && perEmail <= 3) {
      try {
        const token = await issueToken(user.id, user.email, 'password_reset', PASSWORD_RESET_TTL_MS, req);
        await sendEmail({ to: user.email, purpose: 'password_reset', subject: `Reset your ${brandName()} password`,
          text: `Hello ${user.full_name},\n\nA password reset was requested for your account. Choose a new password here:\n${appBaseUrl()}/?reset_password=${token}\n\nThis link expires in 30 minutes and can be used once. If you did not request this, you can ignore this email; your password has not changed.` });
        await writeAudit(db, user.id, null, 'auth.password.reset_requested', 'user', user.id, req);
      } catch (e) { console.error('[email] password reset delivery failed', (e as Error).message); }
    } else {
      await hashPassword('constant-work-' + email); // approximate timing of the found path
    }
    res.status(202).json(GENERIC_FORGOT);
  }));

  app.post('/api/v1/auth/password/reset', asyncRoute(async (req, res) => {
    const { token, password } = req.body || {};
    if (!validPassword(password)) return res.status(400).json({ error: 'validation_error', message: 'Password must contain 12 to 128 characters.' });
    if (await bucket('pw-reset', ip(req), 15 * 60_000) > 30) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    const passHash = await hashPassword(password);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query(`UPDATE user_action_tokens t SET used_at=now()
        FROM users u WHERE t.token_hash=$1 AND t.purpose='password_reset' AND t.used_at IS NULL AND t.expires_at>now()
          AND u.id=t.user_id AND lower(u.email)=t.email AND u.status='active' RETURNING u.*`,
        [typeof token === 'string' ? sha256Hex(token) : '']);
      const user = r.rows[0];
      if (!user) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'token_invalid', message: 'This reset link is invalid, expired or already used.' }); }
      // Completing a reset proves control of the mailbox, so it also verifies the address.
      await client.query(`UPDATE users SET password_hash=$2,password_changed_at=now(),failed_login_attempts=0,locked_until=NULL,
        email_verified_at=COALESCE(email_verified_at,now()),updated_at=now() WHERE id=$1`, [user.id, passHash]);
      await client.query(`UPDATE user_action_tokens SET used_at=now() WHERE user_id=$1 AND purpose='password_reset' AND used_at IS NULL`, [user.id]);
      await client.query(`UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, [user.id]);
      await client.query(`UPDATE mfa_login_challenges SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL`, [user.id]);
      await writeAudit(client, user.id, null, 'auth.password.reset_completed', 'user', user.id, req);
      await client.query('COMMIT');
      await notify(user, 'your password was changed', 'Your password was reset and all signed-in sessions were signed out.', 'password_changed');
      // MFA is NOT bypassed: the next sign-in still requires the second factor.
      res.json({ message: 'Password updated. Sign in with your new password.' });
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }));

  /* ---------------- Password change (authenticated) ---------------- */
  app.post('/api/v1/auth/password/change', authenticate, asyncRoute(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!validPassword(newPassword)) return res.status(400).json({ error: 'validation_error', message: 'New password must contain 12 to 128 characters.' });
    if (await bucket('pw-change', req.auth!.userId, 15 * 60_000) > 10) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    const user = (await db.query('SELECT * FROM users WHERE id=$1', [req.auth!.userId])).rows[0];
    if (typeof currentPassword !== 'string' || !user?.password_hash || !(await verifyPassword(currentPassword, user.password_hash)))
      return res.status(401).json({ error: 'invalid_credentials', message: 'Current password is incorrect.' });
    await db.query(`UPDATE users SET password_hash=$2,password_changed_at=now(),updated_at=now() WHERE id=$1`, [user.id, await hashPassword(newPassword)]);
    const revoked = await db.query(`UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL`, [user.id, req.auth!.sessionId]);
    await writeAudit(db, user.id, req.auth!.tenantId, 'auth.password.changed', 'user', user.id, req);
    await notify(user, 'your password was changed', 'Your password was changed. Other signed-in sessions were signed out.', 'password_changed');
    res.json({ message: 'Password changed. Other sessions were signed out.', otherSessionsRevoked: revoked.rowCount });
  }));

  /* ---------------- MFA: status, setup, enable, disable, recovery codes ---------------- */
  async function mfaRow(userId: string) { return (await db.query('SELECT * FROM user_mfa_totp WHERE user_id=$1', [userId])).rows[0]; }

  /** Verifies a TOTP code with replay protection, or a single-use recovery code. */
  async function checkSecondFactor(userId: string, input: { code?: unknown; recoveryCode?: unknown }): Promise<'totp' | 'recovery' | null> {
    if (typeof input.code === 'string') {
      const row = await mfaRow(userId);
      if (!row || row.status !== 'active') return null;
      const step = verifyTotp(decryptSecret(row.secret_ciphertext, userId), input.code.trim());
      if (step === null) return null;
      const upd = await db.query(`UPDATE user_mfa_totp SET last_used_step=$2 WHERE user_id=$1 AND (last_used_step IS NULL OR last_used_step<$2)`, [userId, step]);
      return upd.rowCount ? 'totp' : null; // already-used code => replay rejected
    }
    if (typeof input.recoveryCode === 'string') {
      const upd = await db.query(`UPDATE user_mfa_recovery_codes SET used_at=now() WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL`,
        [userId, sha256Hex(normaliseRecoveryCode(input.recoveryCode))]);
      return upd.rowCount ? 'recovery' : null;
    }
    return null;
  }
  async function replaceRecoveryCodes(userId: string): Promise<string[]> {
    const codes = newRecoveryCodes();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM user_mfa_recovery_codes WHERE user_id=$1', [userId]);
      for (const c of codes) await client.query('INSERT INTO user_mfa_recovery_codes(user_id,code_hash) VALUES($1,$2)', [userId, sha256Hex(normaliseRecoveryCode(c))]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    return codes;
  }

  app.get('/api/v1/auth/mfa', authenticate, asyncRoute(async (req, res) => {
    const row = await mfaRow(req.auth!.userId);
    const remaining = await db.query('SELECT count(*)::int AS n FROM user_mfa_recovery_codes WHERE user_id=$1 AND used_at IS NULL', [req.auth!.userId]);
    res.json({ enabled: row?.status === 'active', pendingSetup: row?.status === 'pending', recoveryCodesRemaining: remaining.rows[0].n });
  }));

  app.post('/api/v1/auth/mfa/setup', authenticate, asyncRoute(async (req, res) => {
    const user = (await db.query('SELECT * FROM users WHERE id=$1', [req.auth!.userId])).rows[0];
    if (typeof req.body?.password !== 'string' || !(await verifyPassword(req.body.password, user.password_hash)))
      return res.status(401).json({ error: 'invalid_credentials', message: 'Password is incorrect.' });
    const existing = await mfaRow(user.id);
    if (existing?.status === 'active') return res.status(409).json({ error: 'mfa_already_enabled', message: 'Two-step sign-in is already on. Turn it off first to re-enrol.' });
    const secret = newTotpSecret();
    await db.query(`INSERT INTO user_mfa_totp(user_id,secret_ciphertext,status) VALUES($1,$2,'pending')
      ON CONFLICT (user_id) DO UPDATE SET secret_ciphertext=EXCLUDED.secret_ciphertext,status='pending',last_used_step=NULL,created_at=now(),enabled_at=NULL`,
      [user.id, encryptSecret(secret, user.id)]);
    const b32 = base32Encode(secret);
    // The secret is returned exactly once, to the authenticated user, over HTTPS in production.
    res.json({ secret: b32, otpauthUri: otpauthUri(b32, user.email, brandName()) });
  }));

  app.post('/api/v1/auth/mfa/enable', authenticate, asyncRoute(async (req, res) => {
    const userId = req.auth!.userId;
    if (await bucket('mfa-enable', userId, 15 * 60_000) > 10) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    const row = await mfaRow(userId);
    if (!row || row.status !== 'pending') return res.status(409).json({ error: 'mfa_setup_required', message: 'Start setup first.' });
    const step = typeof req.body?.code === 'string' ? verifyTotp(decryptSecret(row.secret_ciphertext, userId), req.body.code.trim()) : null;
    if (step === null) return res.status(400).json({ error: 'code_invalid', message: 'That code is not valid. Check your authenticator app and try again.' });
    await db.query(`UPDATE user_mfa_totp SET status='active',enabled_at=now(),last_used_step=$2 WHERE user_id=$1`, [userId, step]);
    await db.query(`UPDATE users SET mfa_enabled=true,updated_at=now() WHERE id=$1`, [userId]);
    const codes = await replaceRecoveryCodes(userId);
    await writeAudit(db, userId, req.auth!.tenantId, 'auth.mfa.enabled', 'user', userId, req);
    const user = (await db.query('SELECT email,full_name FROM users WHERE id=$1', [userId])).rows[0];
    await notify(user, 'two-step sign-in turned on', 'Two-step sign-in was turned on for your account.', 'mfa_enabled');
    res.json({ enabled: true, recoveryCodes: codes, message: 'Save these recovery codes now. They will not be shown again.' });
  }));

  app.post('/api/v1/auth/mfa/disable', authenticate, asyncRoute(async (req, res) => {
    const userId = req.auth!.userId;
    if (await bucket('mfa-disable', userId, 15 * 60_000) > 10) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    const user = (await db.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
    if (typeof req.body?.password !== 'string' || !(await verifyPassword(req.body.password, user.password_hash)))
      return res.status(401).json({ error: 'invalid_credentials', message: 'Password is incorrect.' });
    if (!(await checkSecondFactor(userId, req.body)))
      return res.status(400).json({ error: 'code_invalid', message: 'A valid authenticator or recovery code is required.' });
    await db.query('DELETE FROM user_mfa_totp WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM user_mfa_recovery_codes WHERE user_id=$1', [userId]);
    await db.query('UPDATE users SET mfa_enabled=false,updated_at=now() WHERE id=$1', [userId]);
    await writeAudit(db, userId, req.auth!.tenantId, 'auth.mfa.disabled', 'user', userId, req);
    await notify(user, 'two-step sign-in turned off', 'Two-step sign-in was turned off for your account.', 'mfa_disabled');
    res.json({ enabled: false });
  }));

  app.post('/api/v1/auth/mfa/recovery-codes', authenticate, asyncRoute(async (req, res) => {
    const userId = req.auth!.userId;
    if (await bucket('mfa-regen', userId, 15 * 60_000) > 10) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    if (!(await checkSecondFactor(userId, { code: req.body?.code })))
      return res.status(400).json({ error: 'code_invalid', message: 'A valid authenticator code is required.' });
    const codes = await replaceRecoveryCodes(userId);
    await writeAudit(db, userId, req.auth!.tenantId, 'auth.mfa.recovery_codes_regenerated', 'user', userId, req);
    res.json({ recoveryCodes: codes, message: 'Previous recovery codes no longer work.' });
  }));

  /* ---------------- MFA login challenge ---------------- */
  const createMfaChallenge = async (userId: string, req: express.Request) => {
    const token = newOpaqueToken();
    await db.query(`INSERT INTO mfa_login_challenges(user_id,token_hash,expires_at,requested_ip) VALUES($1,$2,$3,$4)`,
      [userId, sha256Hex(token), new Date(Date.now() + MFA_CHALLENGE_TTL_MS), ip(req)]);
    return token;
  };

  app.post('/api/v1/auth/mfa/verify', asyncRoute(async (req, res) => {
    const { challengeToken } = req.body || {};
    if (typeof challengeToken !== 'string') return res.status(400).json({ error: 'validation_error', message: 'Sign-in challenge is required.' });
    if (await bucket('mfa-verify-ip', ip(req), 15 * 60_000) > 30) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again later.' });
    // Count the attempt first, atomically, so parallel guesses cannot exceed the limit.
    const ch = (await db.query(`UPDATE mfa_login_challenges SET attempts=attempts+1
      WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING id,user_id,attempts`, [sha256Hex(challengeToken)])).rows[0];
    if (!ch || ch.attempts > MFA_CHALLENGE_MAX_ATTEMPTS)
      return res.status(401).json({ error: 'challenge_invalid', message: 'This sign-in attempt expired or had too many wrong codes. Sign in again.' });
    const method = await checkSecondFactor(ch.user_id, req.body);
    if (!method) {
      await writeAudit(db, ch.user_id, null, 'auth.mfa.failed', 'user', ch.user_id, req);
      return res.status(401).json({ error: 'code_invalid', message: 'That code is not valid.', attemptsRemaining: Math.max(0, MFA_CHALLENGE_MAX_ATTEMPTS - ch.attempts) });
    }
    const consumed = await db.query(`UPDATE mfa_login_challenges SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL`, [ch.id]);
    if (!consumed.rowCount) return res.status(401).json({ error: 'challenge_invalid', message: 'This sign-in attempt was already used.' });
    const user = (await db.query(`SELECT * FROM users WHERE id=$1 AND status='active'`, [ch.user_id])).rows[0];
    if (!user) return res.status(401).json({ error: 'challenge_invalid', message: 'Account is not active.' });
    if (method === 'recovery') {
      const left = (await db.query('SELECT count(*)::int AS n FROM user_mfa_recovery_codes WHERE user_id=$1 AND used_at IS NULL', [user.id])).rows[0].n;
      await notify(user, 'a recovery code was used', `A recovery code was used to sign in. ${left} recovery codes remain.`, 'mfa_recovery_used');
    }
    await completeLogin(user, req, res, `mfa_${method}`);
  }));

  return { sendVerificationEmail: sendVerification, createMfaChallenge };
}
