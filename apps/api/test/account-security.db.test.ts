/**
 * G09 integration tests: email verification, password reset/change and TOTP MFA.
 * Runs against PostgreSQL as the restricted runtime login (see docs/TESTING.md).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetIpRateLimits } from './helpers.js';
import request from 'supertest';
import crypto from 'node:crypto';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { base32Decode, currentTotpStep, hotp } from '../src/account-crypto.js';

const enabled = Boolean(process.env.DATABASE_URL);
const app = enabled ? createApp() : (undefined as any);
const pool = enabled ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 }) : (undefined as any);
afterAll(async () => { if (pool) await pool.end(); });
beforeAll(resetIpRateLimits);
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];
const PASSWORD = 'correct-horse-battery-9';
const unique = () => crypto.randomBytes(5).toString('hex');

class Session {
  cookies = new Map<string, string>();
  absorb(res: request.Response) {
    for (const raw of ([] as string[]).concat(res.headers['set-cookie'] || [])) {
      const [pair] = raw.split(';'); const i = pair.indexOf('=');
      const name = pair.slice(0, i); const value = pair.slice(i + 1);
      if (/Max-Age=0/i.test(raw) || value === '') this.cookies.delete(name); else this.cookies.set(name, value);
    }
    return res;
  }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  async csrf() { if (!this.cookies.get('ucp_csrf')) this.absorb(await request(app).get('/api/v1/auth/csrf')); return this.cookies.get('ucp_csrf')!; }
  async get(path: string) { return this.absorb(await request(app).get(path).set('Cookie', this.header())); }
  async post(path: string, body: unknown = {}) {
    const token = await this.csrf();
    return this.absorb(await request(app).post(path).set('Cookie', this.header()).set('X-CSRF-Token', token).set('Origin', ORIGIN).send(body as object));
  }
}

async function outbox(email: string) {
  return (await pool.query(`SELECT subject, body_text, purpose FROM email_outbox WHERE lower(to_address)=lower($1) ORDER BY created_at`, [email])).rows;
}
async function linkToken(email: string, param: 'verify_email' | 'reset_password') {
  const rows = (await outbox(email)).filter((r: any) => r.body_text?.includes(`${param}=`));
  const m = new RegExp(`${param}=([A-Za-z0-9_-]+)`).exec(rows.at(-1)?.body_text || '');
  if (!m) throw new Error(`no ${param} link for ${email}`);
  return m[1];
}
async function register(opts: { verify?: boolean } = {}) {
  const s = new Session(); const email = `sec-${unique()}@example.test`;
  const res = await s.post('/api/v1/auth/register', { email, password: PASSWORD, fullName: 'Security Tester', organisationName: `Sec ${unique()}` });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  if (opts.verify !== false) expect((await s.post('/api/v1/auth/email/verify', { token: await linkToken(email, 'verify_email') })).status).toBe(200);
  return { s, email };
}
const codeAt = (secretB32: string, stepOffset = 0) => hotp(base32Decode(secretB32), currentTotpStep() + stepOffset);

/** Enrols MFA. The enable code consumes the current step, so the next usable code is step +1. */
async function enrol(s: Session) {
  const setup = await s.post('/api/v1/auth/mfa/setup', { password: PASSWORD });
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  const enable = await s.post('/api/v1/auth/mfa/enable', { code: codeAt(setup.body.secret) });
  expect(enable.status, JSON.stringify(enable.body)).toBe(200);
  return { secret: setup.body.secret as string, recoveryCodes: enable.body.recoveryCodes as string[] };
}
async function passwordStep(email: string, password = PASSWORD) {
  const s = new Session(); const res = await s.post('/api/v1/auth/login', { email, password }); return { s, res };
}

describe.skipIf(!enabled)('G09 email verification', () => {
  it('restricts an unverified account to verification-related routes', async () => {
    const { s, email } = await register({ verify: false });
    const me = await s.get('/api/v1/auth/me');
    expect(me.status).toBe(200); expect(me.body.user.emailVerified).toBe(false);
    expect((await s.get('/api/v1/organisations')).status).toBe(200);
    const wallet = await s.get('/api/v1/wallet');
    expect(wallet.status).toBe(403); expect(wallet.body.error).toBe('email_verification_required');
    expect((await s.post('/api/v1/auth/mfa/setup', { password: PASSWORD })).status).toBe(403);
    const mail = await outbox(email);
    expect(mail).toHaveLength(1);
    expect(mail[0].purpose).toBe('email_verification');
    expect(mail[0].body_text).toMatch(/\?verify_email=[A-Za-z0-9_-]{40,}/);
  });

  it('verifies with the emailed link exactly once, then unlocks the account', async () => {
    const { s, email } = await register({ verify: false });
    const token = await linkToken(email, 'verify_email');
    expect((await s.post('/api/v1/auth/email/verify', { token })).status).toBe(200);
    expect((await s.post('/api/v1/auth/email/verify', { token })).status).toBe(400);
    expect((await s.get('/api/v1/auth/me')).body.user.emailVerified).toBe(true);
    expect((await s.get('/api/v1/wallet')).status).toBe(200);
  });

  it('rejects forged and expired tokens, and stores only token hashes', async () => {
    const { s, email } = await register({ verify: false });
    expect((await s.post('/api/v1/auth/email/verify', { token: 'x'.repeat(43) })).status).toBe(400);
    const token = await linkToken(email, 'verify_email');
    const stored = await pool.query(`SELECT count(*)::int n FROM user_action_tokens WHERE token_hash=$1`, [token]);
    expect(stored.rows[0].n).toBe(0); // plaintext token never stored
    await pool.query(`UPDATE user_action_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=encode(sha256($1::bytea),'hex')`, [token]);
    expect((await s.post('/api/v1/auth/email/verify', { token })).status).toBe(400);
  });

  it('resend invalidates the previous link', async () => {
    const { s, email } = await register({ verify: false });
    const first = await linkToken(email, 'verify_email');
    expect((await s.post('/api/v1/auth/email/resend')).status).toBe(202);
    const second = await linkToken(email, 'verify_email');
    expect(second).not.toBe(first);
    expect((await s.post('/api/v1/auth/email/verify', { token: first })).status).toBe(400);
    expect((await s.post('/api/v1/auth/email/verify', { token: second })).status).toBe(200);
  });
});

describe.skipIf(!enabled)('G09 password reset and change', () => {
  it('gives identical responses for known and unknown addresses (no account enumeration)', async () => {
    const { email } = await register();
    const known = await new Session().post('/api/v1/auth/password/forgot', { email });
    const unknown = await new Session().post('/api/v1/auth/password/forgot', { email: `nobody-${unique()}@example.test` });
    expect(known.status).toBe(202); expect(unknown.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    expect((await outbox(email)).some((m: any) => m.purpose === 'password_reset')).toBe(true);
  });

  it('resets the password with a single-use link and signs out every session', async () => {
    const { s: original, email } = await register();
    await new Session().post('/api/v1/auth/password/forgot', { email });
    const token = await linkToken(email, 'reset_password');
    expect((await new Session().post('/api/v1/auth/password/reset', { token, password: 'short' })).status).toBe(400);
    const NEW = 'brand-new-password-77';
    expect((await new Session().post('/api/v1/auth/password/reset', { token, password: NEW })).status).toBe(200);
    expect((await new Session().post('/api/v1/auth/password/reset', { token, password: 'another-password-88' })).status).toBe(400);
    expect((await original.get('/api/v1/auth/me')).status).toBe(401); // pre-reset session revoked
    expect((await passwordStep(email)).res.status).toBe(401);           // old password rejected
    expect((await passwordStep(email, NEW)).res.status).toBe(200);
    expect((await outbox(email)).some((m: any) => m.purpose === 'password_changed')).toBe(true);
  });

  it('rejects an expired reset link', async () => {
    const { email } = await register();
    await new Session().post('/api/v1/auth/password/forgot', { email });
    const token = await linkToken(email, 'reset_password');
    await pool.query(`UPDATE user_action_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=encode(sha256($1::bytea),'hex')`, [token]);
    expect((await new Session().post('/api/v1/auth/password/reset', { token, password: 'brand-new-password-77' })).status).toBe(400);
  });

  it('caps reset emails per address (3 per hour) without changing the response', async () => {
    const { email } = await register();
    for (let i = 0; i < 5; i++) expect((await new Session().post('/api/v1/auth/password/forgot', { email })).status).toBe(202);
    expect((await outbox(email)).filter((m: any) => m.purpose === 'password_reset')).toHaveLength(3);
  });

  it('a completed reset also verifies an unverified address', async () => {
    const { email } = await register({ verify: false });
    await new Session().post('/api/v1/auth/password/forgot', { email });
    await new Session().post('/api/v1/auth/password/reset', { token: await linkToken(email, 'reset_password'), password: 'brand-new-password-77' });
    const { s } = await passwordStep(email, 'brand-new-password-77');
    expect((await s.get('/api/v1/auth/me')).body.user.emailVerified).toBe(true);
  });

  it('changes the password with the current one and signs out the other sessions only', async () => {
    const { s: a, email } = await register();
    const { s: b } = await passwordStep(email);
    expect((await a.post('/api/v1/auth/password/change', { currentPassword: 'wrong-password-000', newPassword: 'changed-password-55' })).status).toBe(401);
    const ok = await a.post('/api/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: 'changed-password-55' });
    expect(ok.status).toBe(200); expect(ok.body.otherSessionsRevoked).toBeGreaterThanOrEqual(1);
    expect((await a.get('/api/v1/auth/me')).status).toBe(200);
    expect((await b.get('/api/v1/auth/me')).status).toBe(401);
    expect((await passwordStep(email, 'changed-password-55')).res.status).toBe(200);
  });
});

describe.skipIf(!enabled)('G09 two-step sign-in (TOTP)', () => {
  it('requires the password to start setup and a valid code to enable', async () => {
    const { s } = await register();
    expect((await s.post('/api/v1/auth/mfa/setup', { password: 'wrong-password-000' })).status).toBe(401);
    const setup = await s.post('/api/v1/auth/mfa/setup', { password: PASSWORD });
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    expect((await s.post('/api/v1/auth/mfa/enable', { code: '000000' === codeAt(setup.body.secret) ? '111111' : '000000' })).status).toBe(400);
    const enable = await s.post('/api/v1/auth/mfa/enable', { code: codeAt(setup.body.secret) });
    expect(enable.status).toBe(200);
    expect(enable.body.recoveryCodes).toHaveLength(10);
    const status = await s.get('/api/v1/auth/mfa');
    expect(status.body).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 });
    // At rest: encrypted seed, hashed recovery codes.
    const row = (await pool.query(`SELECT t.secret_ciphertext FROM user_mfa_totp t JOIN users u ON u.id=t.user_id WHERE u.id=(SELECT id FROM users WHERE lower(email)=lower($1))`, [(await s.get('/api/v1/auth/me')).body.user.email])).rows[0];
    expect(row.secret_ciphertext).toMatch(/^v1:/); expect(row.secret_ciphertext).not.toContain(setup.body.secret);
    const plain = await pool.query(`SELECT count(*)::int n FROM user_mfa_recovery_codes WHERE code_hash=$1`, [enable.body.recoveryCodes[0]]);
    expect(plain.rows[0].n).toBe(0);
  });

  it('withholds the session after the password step until a valid code is given; codes cannot be replayed', async () => {
    const { s, email } = await register(); const { secret } = await enrol(s);
    const first = await passwordStep(email);
    expect(first.res.status).toBe(200);
    expect(first.res.body).toMatchObject({ mfaRequired: true });
    expect(first.s.cookies.get('ucp_access')).toBeUndefined();
    expect((await first.s.get('/api/v1/auth/me')).status).toBe(401);
    const wrong = await first.s.post('/api/v1/auth/mfa/verify', { challengeToken: first.res.body.challengeToken, code: codeAt(secret, 1) === '123456' ? '654321' : '123456' });
    expect(wrong.status).toBe(401); expect(wrong.body.attemptsRemaining).toBe(4);
    const code = codeAt(secret, 1);
    const ok = await first.s.post('/api/v1/auth/mfa/verify', { challengeToken: first.res.body.challengeToken, code });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await first.s.get('/api/v1/auth/me')).status).toBe(200);
    // Challenge is single-use.
    expect((await first.s.post('/api/v1/auth/mfa/verify', { challengeToken: first.res.body.challengeToken, code })).status).toBe(401);
    // The same code on a fresh challenge is a replay and is rejected.
    const second = await passwordStep(email);
    expect((await second.s.post('/api/v1/auth/mfa/verify', { challengeToken: second.res.body.challengeToken, code })).status).toBe(401);
  });

  it('accepts each recovery code once', async () => {
    const { s, email } = await register(); const { recoveryCodes } = await enrol(s);
    const a = await passwordStep(email);
    expect((await a.s.post('/api/v1/auth/mfa/verify', { challengeToken: a.res.body.challengeToken, recoveryCode: recoveryCodes[0].toUpperCase() })).status).toBe(200);
    const b = await passwordStep(email);
    expect((await b.s.post('/api/v1/auth/mfa/verify', { challengeToken: b.res.body.challengeToken, recoveryCode: recoveryCodes[0] })).status).toBe(401);
    expect((await a.s.get('/api/v1/auth/mfa')).body.recoveryCodesRemaining).toBe(9);
    expect((await outbox(email)).some((m: any) => m.purpose === 'mfa_recovery_used')).toBe(true);
  });

  it('locks a challenge after 5 wrong codes, even if the 6th is correct', async () => {
    const { s, email } = await register(); const { secret } = await enrol(s);
    const c = await passwordStep(email);
    const good = codeAt(secret, 1); const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await c.s.post('/api/v1/auth/mfa/verify', { challengeToken: c.res.body.challengeToken, code: bad })).status).toBe(401);
    const locked = await c.s.post('/api/v1/auth/mfa/verify', { challengeToken: c.res.body.challengeToken, code: good });
    expect(locked.status).toBe(401); expect(locked.body.error).toBe('challenge_invalid');
  });

  it('rejects an expired challenge', async () => {
    const { s, email } = await register(); const { secret } = await enrol(s);
    const c = await passwordStep(email);
    await pool.query(`UPDATE mfa_login_challenges SET expires_at=now()-interval '1 second' WHERE token_hash=encode(sha256($1::bytea),'hex')`, [c.res.body.challengeToken]);
    expect((await c.s.post('/api/v1/auth/mfa/verify', { challengeToken: c.res.body.challengeToken, code: codeAt(secret, 1) })).status).toBe(401);
  });

  it('password reset does not bypass two-step sign-in', async () => {
    const { s, email } = await register(); await enrol(s);
    await new Session().post('/api/v1/auth/password/forgot', { email });
    await new Session().post('/api/v1/auth/password/reset', { token: await linkToken(email, 'reset_password'), password: 'post-reset-password-1' });
    const after = await passwordStep(email, 'post-reset-password-1');
    expect(after.res.body.mfaRequired).toBe(true);
    expect(after.s.cookies.get('ucp_access')).toBeUndefined();
  });

  it('regenerating recovery codes invalidates the old set', async () => {
    const { s, email } = await register(); const { secret, recoveryCodes } = await enrol(s);
    const regen = await s.post('/api/v1/auth/mfa/recovery-codes', { code: codeAt(secret, 1) });
    expect(regen.status, JSON.stringify(regen.body)).toBe(200);
    const c = await passwordStep(email);
    expect((await c.s.post('/api/v1/auth/mfa/verify', { challengeToken: c.res.body.challengeToken, recoveryCode: recoveryCodes[1] })).status).toBe(401);
    const c2 = await passwordStep(email);
    expect((await c2.s.post('/api/v1/auth/mfa/verify', { challengeToken: c2.res.body.challengeToken, recoveryCode: regen.body.recoveryCodes[0] })).status).toBe(200);
  });

  it('turning MFA off needs the password and a second factor; sign-in is then one step', async () => {
    const { s, email } = await register(); const { recoveryCodes } = await enrol(s);
    expect((await s.post('/api/v1/auth/mfa/disable', { password: PASSWORD, code: '000000' })).status).toBeGreaterThanOrEqual(400);
    expect((await s.post('/api/v1/auth/mfa/disable', { password: 'wrong-password-000', recoveryCode: recoveryCodes[0] })).status).toBe(401);
    expect((await s.post('/api/v1/auth/mfa/disable', { password: PASSWORD, recoveryCode: recoveryCodes[0] })).status).toBe(200);
    const login = await passwordStep(email);
    expect(login.res.body.mfaRequired).toBeUndefined();
    expect((await login.s.get('/api/v1/auth/me')).status).toBe(200);
    const audit = await pool.query(`SELECT action FROM audit_events WHERE actor_user_id=(SELECT id FROM users WHERE lower(email)=lower($1)) ORDER BY occurred_at`, [email]);
    const actions = audit.rows.map((r: any) => r.action);
    for (const a of ['auth.email.verified', 'auth.mfa.enabled', 'auth.mfa.disabled']) expect(actions).toContain(a);
  });
});
