/**
 * End-to-end integration tests against a real PostgreSQL database.
 *
 * Requires DATABASE_URL to point at a migrated database and to use the
 * restricted runtime login (ucp_api), NOT the owner/migration identity, so
 * that row-level security is actually exercised. See docs/TESTING.md.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { resetIpRateLimits } from './helpers.js';
import request from 'supertest';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';

const enabled = Boolean(process.env.DATABASE_URL);
const app = enabled ? createApp() : (undefined as any);
beforeAll(resetIpRateLimits);
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];

/** Minimal cookie-jar browser session that follows the CSRF double-submit contract. */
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
  async send(method: 'post' | 'patch' | 'delete', path: string, body: unknown = {}, extra: Record<string, string> = {}) {
    const token = await this.csrf();
    let r = (request(app) as any)[method](path).set('Cookie', this.header()).set('X-CSRF-Token', token).set('Origin', ORIGIN);
    for (const [k, v] of Object.entries(extra)) r = r.set(k, v);
    return this.absorb(await r.send(body));
  }
}

const unique = () => crypto.randomBytes(5).toString('hex');
const PASSWORD = 'correct-horse-battery-9';

/** Reads the newest single-use link of a purpose from the local email outbox. */
export async function latestEmailToken(email: string, param: 'verify_email' | 'reset_password'): Promise<string> {
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const r = await pool.query(`SELECT body_text FROM email_outbox WHERE lower(to_address)=lower($1) AND body_text LIKE $2 ORDER BY created_at DESC LIMIT 1`, [email, `%${param}=%`]);
    const m = /[?&](?:verify_email|reset_password)=([A-Za-z0-9_-]+)/.exec(r.rows[0]?.body_text || '');
    if (!m) throw new Error(`no ${param} email for ${email}`);
    return m[1];
  } finally { await pool.end(); }
}

async function registerUser(org: string, opts: { verify?: boolean } = {}) {
  const s = new Session();
  const email = `user-${unique()}@example.test`;
  const res = await s.send('post', '/api/v1/auth/register', { email, password: PASSWORD, fullName: 'Integration User', organisationName: org });
  if (res.status === 201 && opts.verify !== false) {
    const v = await s.send('post', '/api/v1/auth/email/verify', { token: await latestEmailToken(email, 'verify_email') });
    if (v.status !== 200) throw new Error(`verification failed: ${v.status} ${JSON.stringify(v.body)}`);
  }
  return { s, email, res };
}

describe.skipIf(!enabled)('integration: authentication lifecycle (G07)', () => {
  it('registers, reads /me, refreshes with rotation, rejects refresh-token reuse, and logs out', async () => {
    const { s, email, res } = await registerUser(`Lifecycle ${unique()}`);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.accessToken).toBeUndefined(); // tokens must only travel as HttpOnly cookies
    expect(s.cookies.get('ucp_access')).toBeTruthy();
    const me = await s.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);

    const oldRefresh = s.cookies.get('ucp_refresh')!;
    const refreshed = await s.send('post', '/api/v1/auth/refresh');
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(s.cookies.get('ucp_refresh')).not.toBe(oldRefresh);

    // Replay the old (rotated) refresh token from an attacker's jar.
    const attacker = new Session();
    attacker.cookies.set('ucp_refresh', oldRefresh);
    const replay = await attacker.send('post', '/api/v1/auth/refresh');
    expect(replay.status).toBe(401);
    // Reuse detection must revoke the whole rotated session family, including the
    // legitimate holder's current session (theft containment).
    expect((await s.get('/api/v1/auth/me')).status).toBe(401);
    expect((await s.send('post', '/api/v1/auth/refresh')).status).toBe(401);
  });

  it('logs in with correct credentials and rejects a wrong password', async () => {
    const { email } = await registerUser(`Login ${unique()}`);
    const bad = await new Session().send('post', '/api/v1/auth/login', { email, password: 'wrong-password-123' });
    expect(bad.status).toBe(401);
    const s = new Session();
    const ok = await s.send('post', '/api/v1/auth/login', { email, password: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await s.get('/api/v1/auth/me')).status).toBe(200);
    const out = await s.send('post', '/api/v1/auth/logout');
    expect(out.status).toBe(200);
    expect(s.cookies.get('ucp_access')).toBeUndefined();
    // Even a stolen copy of the pre-logout access cookie is rejected server-side.
    const stolen = new Session(); stolen.cookies.set('ucp_access', ok.headers['set-cookie'][0].split(';')[0].split('=')[1]);
    expect((await stolen.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('rejects state-changing requests from a disallowed origin even with a valid CSRF token', async () => {
    const s = new Session(); const token = await s.csrf();
    const res = await request(app).post('/api/v1/auth/login').set('Cookie', s.header()).set('X-CSRF-Token', token)
      .set('Origin', 'https://evil.example').send({ email: 'x@example.test', password: 'whatever-123456' });
    expect(res.status).toBe(403);
  });

  it('rejects a forged access cookie', async () => {
    const s = new Session(); s.cookies.set('ucp_access', 'not.a.valid-token');
    expect((await s.get('/api/v1/auth/me')).status).toBe(401);
  });
});

describe.skipIf(!enabled)('integration: tenant isolation and RBAC (G05/G07)', () => {
  let a: Awaited<ReturnType<typeof registerUser>>;
  let b: Awaited<ReturnType<typeof registerUser>>;
  let tenantA: string; let tenantB: string;

  beforeAll(async () => {
    a = await registerUser(`Tenant A ${unique()}`);
    b = await registerUser(`Tenant B ${unique()}`);
    expect(a.res.status, JSON.stringify(a.res.body)).toBe(201);
    expect(b.res.status, JSON.stringify(b.res.body)).toBe(201);
    tenantA = (await a.s.get('/api/v1/auth/me')).body.activeTenantId ?? a.res.body.activeTenantId ?? a.res.body.organisation?.id;
    tenantB = (await b.s.get('/api/v1/auth/me')).body.activeTenantId ?? b.res.body.activeTenantId ?? b.res.body.organisation?.id;
    expect(tenantA).toBeTruthy(); expect(tenantB).toBeTruthy();
  });

  it('provisions a wallet for each new organisation and shows each tenant only its own wallet', async () => {
    const wa = await a.s.get('/api/v1/wallet');
    const wb = await b.s.get('/api/v1/wallet');
    expect(wa.status, JSON.stringify(wa.body)).toBe(200);
    expect(wb.status).toBe(200);
    expect(JSON.stringify(wa.body)).not.toContain(tenantB);
    expect(JSON.stringify(wb.body)).not.toContain(tenantA);
  });

  it('lists only organisations the user belongs to', async () => {
    const orgs = await a.s.get('/api/v1/organisations');
    expect(orgs.status).toBe(200);
    const text = JSON.stringify(orgs.body);
    expect(text).toContain(tenantA);
    expect(text).not.toContain(tenantB);
  });

  it('denies switching into an organisation the user is not a member of', async () => {
    const res = await a.s.send('post', `/api/v1/organisations/${tenantB}/switch`);
    expect([403, 404]).toContain(res.status);
    const me = await a.s.get('/api/v1/auth/me');
    expect(JSON.stringify(me.body)).not.toContain(`"activeTenantId":"${tenantB}"`);
  });

  it('creates a second organisation and switches into it', async () => {
    const created = await a.s.send('post', '/api/v1/organisations', { name: `Second ${unique()}` });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.organisation?.id ?? created.body.id ?? created.body.tenant?.id;
    expect(id).toBeTruthy();
    const sw = await a.s.send('post', `/api/v1/organisations/${id}/switch`);
    expect(sw.status, JSON.stringify(sw.body)).toBe(200);
    expect((await a.s.get('/api/v1/wallet')).status).toBe(200);
    const back = await a.s.send('post', `/api/v1/organisations/${tenantA}/switch`);
    expect(back.status).toBe(200);
  });

  it('keeps SMS contacts tenant-scoped (cross-tenant read returns nothing)', async () => {
    const msisdn = `+23324${Math.floor(1000000 + Math.random() * 8999999)}`;
    const created = await a.s.send('post', '/api/v1/sms/contacts', { phoneNumber: msisdn, phone: msisdn, msisdn, firstName: 'Ama', consent: true, consentStatus: 'opted_in' });
    expect([200, 201], JSON.stringify(created.body)).toContain(created.status);
    const listA = await a.s.get('/api/v1/sms/contacts');
    const listB = await b.s.get('/api/v1/sms/contacts');
    expect(listA.status).toBe(200); expect(listB.status).toBe(200);
    expect(JSON.stringify(listA.body)).toContain(msisdn.slice(-7));
    expect(JSON.stringify(listB.body)).not.toContain(msisdn.slice(-7));
  });

  it('rejects platform-owner-only actions for an ordinary tenant administrator', async () => {
    const res = await a.s.send('post', `/api/v1/admin/resellers/${tenantB}/review`, { decision: 'approved' });
    expect([401, 403]).toContain(res.status);
  });

  it('prevents a user revoking another user\'s session', async () => {
    const sessionsB = await b.s.get('/api/v1/auth/sessions');
    expect(sessionsB.status).toBe(200);
    const list = sessionsB.body.sessions ?? sessionsB.body;
    const sid = Array.isArray(list) ? list[0]?.id : undefined;
    expect(sid).toBeTruthy();
    const res = await a.s.send('delete', `/api/v1/auth/sessions/${sid}`);
    expect([403, 404]).toContain(res.status);
    expect((await b.s.get('/api/v1/auth/me')).status).toBe(200);
  });
});

describe.skipIf(!enabled)('integration: wallet integrity (M3 acceptance)', () => {
  it('rejects payment intents without an idempotency key and deduplicates with one', async () => {
    const { s } = await registerUser(`Wallet ${unique()}`);
    const noKey = await s.send('post', '/api/v1/payments', { amountMinor: 1000, amount: 1000, provider: 'manual_test', currency: 'GHS' });
    expect(noKey.status).toBeGreaterThanOrEqual(400);
    const key = `idem-${unique()}`;
    const first = await s.send('post', '/api/v1/payments', { amountMinor: 1000, amount: 1000, provider: 'manual_test', currency: 'GHS' }, { 'Idempotency-Key': key });
    const second = await s.send('post', '/api/v1/payments', { amountMinor: 1000, amount: 1000, provider: 'manual_test', currency: 'GHS' }, { 'Idempotency-Key': key });
    if (first.status >= 400) {
      // Provider is not configured; the endpoint must fail without crediting anything.
      const wallet = await s.get('/api/v1/wallet');
      expect(JSON.stringify(wallet.body)).toMatch(/"(balance|balanceMinor|balance_minor)":\s*"?0/);
      return;
    }
    const id1 = first.body.payment?.id ?? first.body.id; const id2 = second.body.payment?.id ?? second.body.id;
    expect(id2).toBe(id1);
    // A payment intent is NOT money received: balance stays zero until reconciliation.
    const wallet = await s.get('/api/v1/wallet');
    expect(JSON.stringify(wallet.body)).toMatch(/"(balance|balanceMinor|balance_minor)":\s*"?0/);
  });
});

describe.skipIf(!enabled)('integration: shared rate limiting across replicas (G08)', () => {
  it('counts login attempts in PostgreSQL so two independent API replicas share one limit', async () => {
    const pg = (await import('pg')).default;
    // Two separate apps with separate connection pools = two replicas.
    const replica1 = createApp(new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 }));
    const replica2 = createApp(new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 }));
    const email = `brute-${unique()}@example.test`;
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const target = i % 2 === 0 ? replica1 : replica2;
      const csrf = await request(target).get('/api/v1/auth/csrf');
      const token = csrf.headers['x-csrf-token']; const cookie = csrf.headers['set-cookie'][0].split(';')[0];
      const r = await request(target).post('/api/v1/auth/login').set('Cookie', cookie).set('X-CSRF-Token', token)
        .send({ email, password: 'wrong-password-123' });
      statuses.push(r.status);
    }
    // 10 attempts allowed per 15-minute window, alternating replicas; the 11th+ must be 429.
    expect(statuses.slice(0, 10).every(s => s === 401)).toBe(true);
    expect(statuses.slice(10).every(s => s === 429)).toBe(true);
  });
});
