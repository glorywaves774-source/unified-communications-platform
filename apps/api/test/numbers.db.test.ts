/**
 * v19 virtual numbers: Platform Owner pool, renting (wallet-charged), call handling with
 * business hours, carrier callbacks, SMS on the number, renewals, suspension and release.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { runNumberRenewalsOnce } from '../src/numbers.js';
import { latestEmailToken, resetIpRateLimits } from './helpers.js';

const enabled = Boolean(process.env.DATABASE_URL);
const SECRET = 'numbers-webhook-secret-' + crypto.randomBytes(8).toString('hex');
process.env.PROVIDER_WEBHOOK_SECRET = SECRET;
const app = enabled ? createApp() : (undefined as any);
const pool = enabled ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 }) : (undefined as any);
const unique = () => crypto.randomBytes(4).toString('hex');
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];
const testNumber = () => '+23330' + String(crypto.randomInt(1000000, 9999999));

async function platform<T>(fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query(`SELECT set_config('app.is_platform_owner','true',true)`); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function session(opts: { owner?: boolean; org?: string } = {}) {
  const email = `num-${opts.owner ? 'owner' : 'org'}-${unique()}@example.test`;
  const saved = process.env.PLATFORM_OWNER_EMAIL; if (opts.owner) process.env.PLATFORM_OWNER_EMAIL = email;
  const c = await request(app).get('/api/v1/auth/csrf');
  let token = c.headers['x-csrf-token']; const csrf = c.headers['set-cookie'][0].split(';')[0];
  const reg = await request(app).post('/api/v1/auth/register').set('Cookie', csrf).set('X-CSRF-Token', token).set('Origin', ORIGIN)
    .send({ email, password: 'numbers-password-12', fullName: 'Numbers Tester', organisationName: opts.org || `Org ${unique()}` });
  process.env.PLATFORM_OWNER_EMAIL = saved;
  expect(reg.status).toBe(201);
  token = reg.headers['x-csrf-token'];
  const cookies = reg.headers['set-cookie'].map((s: string) => s.split(';')[0]).join('; ');
  const send = (m: 'post' | 'patch', path: string, body: object = {}) => (request(app) as any)[m](path).set('Cookie', cookies).set('X-CSRF-Token', token).set('Origin', ORIGIN).send(body);
  expect((await send('post', '/api/v1/auth/email/verify', { token: await latestEmailToken(email, 'verify_email') })).status).toBe(200);
  return { get: (p: string) => request(app).get(p).set('Cookie', cookies), send, tenantId: reg.body.organisation?.id as string };
}
async function fund(tenantId: string, amount: number) {
  await platform(async c => {
    const w = (await c.query('SELECT ledger_account_id FROM wallets WHERE tenant_id=$1', [tenantId])).rows[0];
    const cash = (await c.query(`SELECT id FROM ledger_accounts WHERE system_key='system:cash-clearing'`)).rows[0];
    const e = (await c.query(`INSERT INTO journal_entries(tenant_id,reference,entry_type,description) VALUES($1,$2,'funding','Test funding') RETURNING id`, [tenantId, 'JE-TEST-' + unique()])).rows[0];
    await c.query(`INSERT INTO journal_lines(journal_entry_id,ledger_account_id,debit,credit) VALUES($1,$2,$3,0),($1,$4,0,$3)`, [e.id, cash.id, amount, w.ledger_account_id]);
  });
}
const call = (to: string, callId = 'call-' + unique()) => request(app).post('/api/v1/webhooks/voice-inbound/mock').set('X-Webhook-Secret', SECRET).send({ callId, from: '0244111222', to });

describe.skipIf(!enabled)('virtual numbers (v19)', () => {
  let owner: Awaited<ReturnType<typeof session>>; let a: Awaited<ReturnType<typeof session>>; let b: Awaited<ReturnType<typeof session>>;
  const free = testNumber(), paid = testNumber(), voiceOnly = testNumber();
  let rental: any;

  beforeAll(async () => {
    await resetIpRateLimits();
    owner = await session({ owner: true }); a = await session({ org: 'Akwaaba Clinic' }); b = await session();
  });
  afterAll(async () => { await pool?.end(); });

  it('only the Platform Owner manages the pool; real numbers need a source', async () => {
    expect((await a.get('/api/v1/admin/numbers')).status).toBe(403);
    expect((await a.send('post', '/api/v1/admin/numbers', { numbers: [free], numberType: 'geographic', capabilities: ['voice'] })).status).toBe(403);
    expect((await owner.send('post', '/api/v1/admin/numbers', { numbers: [free], numberType: 'geographic', capabilities: ['voice'] })).status).toBe(400);
    const add = await owner.send('post', '/api/v1/admin/numbers', { numbers: `${free}\n0${free.slice(4)}\nnot-a-number`, numberType: 'geographic', region: 'Greater Accra', capabilities: ['voice', 'sms'], source: 'Test allocation REF-1' });
    expect(add.body).toEqual({ added: 1, duplicates: 1, invalid: ['not-a-number'] });
    await owner.send('post', '/api/v1/admin/numbers', { numbers: [paid], numberType: 'geographic', region: 'Greater Accra', capabilities: ['voice'], source: 'Test allocation REF-2', monthlyPrice: 50, setupPrice: 20 });
    await owner.send('post', '/api/v1/admin/numbers', { numbers: [voiceOnly], numberType: 'toll_free', capabilities: ['voice'], isTest: true });
  });

  it('customers search available numbers without seeing who holds others', async () => {
    const r = await a.get(`/api/v1/numbers/available?contains=${free.slice(-7)}`);
    expect(r.status).toBe(200); expect(r.body.numbers).toHaveLength(1);
    expect(Object.keys(r.body.numbers[0]).sort()).toEqual(['capabilities', 'e164', 'id', 'is_test', 'monthly_price', 'number_type', 'region', 'setup_price']);
    expect((await a.get('/api/v1/numbers/available?type=toll_free')).body.numbers.map((n: any) => n.e164)).toContain(voiceOnly);
  });

  it('renting needs a purpose and declaration, charges the wallet, and enables SMS on the number', async () => {
    const pick = (await a.get(`/api/v1/numbers/available?contains=${free.slice(-7)}`)).body.numbers[0];
    expect((await a.send('post', '/api/v1/numbers', { numberId: pick.id, purpose: 'Clinic reception line' })).status).toBe(400);
    const r = await a.send('post', '/api/v1/numbers', { numberId: pick.id, label: 'Reception', purpose: 'Clinic reception line', declaration: true });
    expect(r.status).toBe(201); rental = r.body.number;
    expect((await b.send('post', '/api/v1/numbers', { numberId: pick.id, purpose: 'Taking it too', declaration: true })).status).toBe(409);
    // SMS-capable: texts to it reach the organisation's inbox.
    const sms = await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from: '0244111222', to: free, text: 'Hello clinic' });
    expect(sms.body.routed).toBe(true);
    expect((await a.get('/api/v1/sms/inbox')).body.messages[0]).toMatchObject({ to_number: free, body: 'Hello clinic' });
    // Priced number: refused without balance, rented after funding, GHS 70 charged.
    const p = (await a.get(`/api/v1/numbers/available?contains=${paid.slice(-7)}`)).body.numbers[0];
    const poor = await a.send('post', '/api/v1/numbers', { numberId: p.id, purpose: 'Second line', declaration: true });
    expect(poor.status).toBe(402); expect(poor.body.required).toBe(70);
    await fund(a.tenantId, 100);
    const ok = await a.send('post', '/api/v1/numbers', { numberId: p.id, purpose: 'Second line', declaration: true });
    expect(ok.status).toBe(201); expect(ok.body.charged).toBe(70);
    expect(Number((await a.get('/api/v1/billing/summary')).body.wallet.balance)).toBe(30);
    expect((await a.get('/api/v1/numbers')).body.numbers).toHaveLength(2);
    expect((await b.get('/api/v1/numbers')).body.numbers).toHaveLength(0);
  });

  it('call handling: validated settings, business hours, test calls and carrier callbacks', async () => {
    expect((await a.send('patch', `/api/v1/numbers/${rental.id}`, { openAction: 'forward', openTarget: 'nope' })).status).toBe(400);
    expect((await a.send('patch', `/api/v1/numbers/${rental.id}`, { openAction: 'ivr', openTarget: crypto.randomUUID() })).status).toBe(400);
    const r = await a.send('patch', `/api/v1/numbers/${rental.id}`, { openAction: 'forward', openTarget: '0244999888', afterAction: 'voicemail', greeting: 'Akwaaba Clinic is closed. Leave a message.', hours: { days: [1, 2, 3, 4, 5, 6, 7], open: '00:00', close: '23:59' } });
    expect(r.status).toBe(200);
    const t1 = await a.send('post', `/api/v1/numbers/${rental.id}/test-call`, { at: '2026-12-01T09:00:00Z' });
    expect(t1.body.decision).toMatchObject({ action: 'forward', to: '+233244999888', open: true });
    // Live carrier call: needs the secret; returns the instruction; logged for the organisation only.
    expect((await request(app).post('/api/v1/webhooks/voice-inbound/mock').send({ callId: 'x-12345', from: '0244111222', to: free })).status).toBe(401);
    const liveId = 'carrier-call-001-' + unique();
    const live = await call(free, liveId);
    expect(live.body).toEqual({ action: 'forward', to: '+233244999888', record: false });
    expect((await call('+233300000000')).body.say).toMatch(/not in service/);
    const st = await request(app).post('/api/v1/webhooks/voice-status/mock').set('X-Webhook-Secret', SECRET).send({ callId: liveId, status: 'completed', durationSeconds: 42 });
    expect(st.status).toBe(200);
    const calls = (await a.get(`/api/v1/numbers/${rental.id}/calls`)).body.calls;
    expect(calls.find((c: any) => !c.metadata.simulated)).toMatchObject({ status: 'completed', duration_seconds: 42 });
    expect((await b.get(`/api/v1/numbers/${rental.id}/calls`)).status).toBe(404);
    // Closed hours → voicemail with greeting.
    await a.send('patch', `/api/v1/numbers/${rental.id}`, { hours: { days: [1], open: '08:00', close: '09:00' } });
    expect((await a.send('post', `/api/v1/numbers/${rental.id}/test-call`, { at: '2026-12-01T20:00:00Z' })).body.decision).toMatchObject({ action: 'voicemail', say: 'Akwaaba Clinic is closed. Leave a message.', record: true });
  });

  it('renewals: charge monthly, suspend when the wallet is short, release after 7 days', async () => {
    const priced = (await a.get('/api/v1/numbers')).body.numbers.find((n: any) => n.e164 === paid);
    const due = new Date(Date.now() - 60_000);
    await platform(c => c.query('UPDATE tenant_numbers SET next_renewal_at=$2 WHERE id=$1', [priced.id, due]));
    let r = await runNumberRenewalsOnce(pool as any);
    expect(r.suspended).toBeGreaterThanOrEqual(1); // wallet has 30, renewal costs 50
    expect((await a.get('/api/v1/numbers')).body.numbers.find((n: any) => n.id === priced.id).status).toBe('suspended');
    expect((await call(paid)).body.say).toMatch(/not in service/); // suspended numbers do not route
    await fund(a.tenantId, 100);
    r = await runNumberRenewalsOnce(pool as any);
    const after = (await a.get('/api/v1/numbers')).body.numbers.find((n: any) => n.id === priced.id);
    expect(after.status).toBe('active'); expect(new Date(after.next_renewal_at).getTime()).toBeGreaterThan(Date.now());
    expect(Number((await a.get('/api/v1/billing/summary')).body.wallet.balance)).toBe(80);
    // Suspended for more than 7 days → released into 30-day quarantine.
    await platform(c => c.query(`UPDATE tenant_numbers SET status='suspended', suspended_at=now() - interval '8 days', next_renewal_at=now() - interval '1 minute', monthly_price=1000 WHERE id=$1`, [priced.id]));
    r = await runNumberRenewalsOnce(pool as any);
    expect(r.released).toBeGreaterThanOrEqual(1);
    const pool_ = (await owner.get('/api/v1/admin/numbers?status=quarantine')).body.numbers.map((n: any) => n.e164);
    expect(pool_).toContain(paid);
  });

  it('release needs the number typed back; SMS routing stops; owner sees the pool', async () => {
    expect((await a.send('post', `/api/v1/numbers/${rental.id}/release`, { confirm: 'wrong' })).status).toBe(400);
    const r = await a.send('post', `/api/v1/numbers/${rental.id}/release`, { confirm: free });
    expect(r.status).toBe(200);
    expect((await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from: '0244111222', to: free, text: 'Hi' })).body.routed).toBe(false);
    const all = (await owner.get('/api/v1/admin/numbers')).body;
    expect(all.numbers.find((n: any) => n.e164 === free).status).toBe('quarantine');
    expect(all.summary.quarantine).toBeGreaterThanOrEqual(2);
    // Quarantine ends → available again.
    await platform(c => c.query(`UPDATE number_inventory SET quarantine_until=now() - interval '1 minute' WHERE e164=$1`, [free]));
    await runNumberRenewalsOnce(pool as any);
    expect((await b.get(`/api/v1/numbers/available?contains=${free.slice(-7)}`)).body.numbers).toHaveLength(1);
  });
});
