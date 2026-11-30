/**
 * G14 concurrency: security and money controls must hold when requests arrive
 * simultaneously, not just one after another.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetIpRateLimits, latestEmailToken } from './helpers.js';

const enabled = Boolean(process.env.DATABASE_URL);
const app = enabled ? createApp() : (undefined as any);
const unique = () => crypto.randomBytes(5).toString('hex');
beforeAll(resetIpRateLimits);

async function csrf() {
  const r = await request(app).get('/api/v1/auth/csrf');
  return { token: r.headers['x-csrf-token'] as string, cookie: r.headers['set-cookie'][0].split(';')[0] as string };
}
async function verifiedSession() {
  const { token, cookie } = await csrf();
  const email = `conc-${unique()}@example.test`;
  const reg = await request(app).post('/api/v1/auth/register').set('Cookie', cookie).set('X-CSRF-Token', token)
    .send({ email, password: 'concurrency-password-1', fullName: 'Concurrency Tester', organisationName: `Conc ${unique()}` });
  expect(reg.status).toBe(201);
  const cookies = [cookie, ...reg.headers['set-cookie'].map((c: string) => c.split(';')[0]).filter((c: string) => !c.startsWith('ucp_csrf='))].join('; ');
  const v = await request(app).post('/api/v1/auth/email/verify').set('Cookie', cookies).set('X-CSRF-Token', token)
    .send({ token: await latestEmailToken(email, 'verify_email') });
  expect(v.status).toBe(200);
  return { cookies, token, email };
}

describe.skipIf(!enabled)('G14 concurrency', () => {
  it('login brute-force limit is exact under 30 simultaneous attempts (atomic counter)', async () => {
    const email = `burst-${unique()}@example.test`;
    const { token, cookie } = await csrf();
    const results = await Promise.all(Array.from({ length: 30 }, () =>
      request(app).post('/api/v1/auth/login').set('Cookie', cookie).set('X-CSRF-Token', token).send({ email, password: 'wrong-password-123' })));
    const counts = results.reduce((m: Record<number, number>, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});
    expect(counts[401]).toBe(10);
    expect(counts[429]).toBe(20);
  });

  it('20 simultaneous payment intents with one idempotency key create exactly one record', async () => {
    const s = await verifiedSession();
    const key = `conc-${unique()}`;
    const results = await Promise.all(Array.from({ length: 20 }, () =>
      request(app).post('/api/v1/payments').set('Cookie', s.cookies).set('X-CSRF-Token', s.token).set('Idempotency-Key', key)
        .send({ amountMinor: 2500, amount: 2500, provider: 'manual_test', currency: 'GHS' })));
    const ok = results.filter(r => r.status < 300);
    const ids = new Set(ok.map(r => r.body.payment?.id ?? r.body.id));
    // Some requests may be refused with a conflict while the first is in flight; none may create a duplicate.
    for (const r of results) expect([200, 201, 409]).toContain(r.status);
    expect(ids.size).toBe(1);
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const tenant = (await request(app).get('/api/v1/auth/me').set('Cookie', s.cookies)).body.activeOrganisationId;
      await pool.query('BEGIN');
      await pool.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenant]);
      const rows = await pool.query(`SELECT count(*)::int n FROM payments WHERE tenant_id=$1`, [tenant]);
      await pool.query('COMMIT');
      expect(rows.rows[0].n).toBe(1);
    } finally { await pool.end(); }
    const wallet = await request(app).get('/api/v1/wallet').set('Cookie', s.cookies);
    expect(JSON.stringify(wallet.body)).toMatch(/"(balance|balanceMinor|balance_minor)":\s*"?0/); // an intent is not money received
  });

  it('a single-use verification link succeeds exactly once under 10 simultaneous uses', async () => {
    const { token, cookie } = await csrf();
    const email = `race-${unique()}@example.test`;
    const reg = await request(app).post('/api/v1/auth/register').set('Cookie', cookie).set('X-CSRF-Token', token)
      .send({ email, password: 'concurrency-password-1', fullName: 'Race Tester', organisationName: `Race ${unique()}` });
    expect(reg.status).toBe(201);
    const link = await latestEmailToken(email, 'verify_email');
    const results = await Promise.all(Array.from({ length: 10 }, () =>
      request(app).post('/api/v1/auth/email/verify').set('Cookie', cookie).set('X-CSRF-Token', token).send({ token: link })));
    expect(results.filter(r => r.status === 200)).toHaveLength(1);
    expect(results.filter(r => r.status === 400)).toHaveLength(9);
  });
});
