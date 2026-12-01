/**
 * v18: two-way SMS, programmable USSD and payment collection (features modelled on Hubtel),
 * using the mock SMS and mobile-money providers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { mockCollectRequests } from '../src/engagement.js';
import { latestEmailToken, resetIpRateLimits } from './helpers.js';

const enabled = Boolean(process.env.DATABASE_URL);
const SECRET = 'test-webhook-secret-' + crypto.randomBytes(8).toString('hex');
process.env.PROVIDER_WEBHOOK_SECRET = SECRET;
const app = enabled ? createApp() : (undefined as any);
const pool = enabled ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 }) : (undefined as any);
const unique = () => crypto.randomBytes(4).toString('hex');
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];
const mtn = () => '+23324' + String(crypto.randomInt(1000000, 9999999));
const shortCode = () => String(crypto.randomInt(10000, 99999));
const ussdCode = () => `*${crypto.randomInt(100, 999)}*${crypto.randomInt(1, 99999)}#`;

async function platform<T>(fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query(`SELECT set_config('app.is_platform_owner','true',true)`); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function session(org = `Org ${unique()}`) {
  const email = `eng-${unique()}@example.test`;
  const c = await request(app).get('/api/v1/auth/csrf');
  let token = c.headers['x-csrf-token']; const csrf = c.headers['set-cookie'][0].split(';')[0];
  const reg = await request(app).post('/api/v1/auth/register').set('Cookie', csrf).set('X-CSRF-Token', token).set('Origin', ORIGIN)
    .send({ email, password: 'engagement-password-1', fullName: 'Engagement Tester', organisationName: org });
  expect(reg.status).toBe(201);
  token = reg.headers['x-csrf-token'];
  const cookies = reg.headers['set-cookie'].map((s: string) => s.split(';')[0]).join('; ');
  const send = (m: 'post' | 'patch' | 'delete', path: string, body: object = {}) => (request(app) as any)[m](path).set('Cookie', cookies).set('X-CSRF-Token', token).set('Origin', ORIGIN).send(body);
  expect((await send('post', '/api/v1/auth/email/verify', { token: await latestEmailToken(email, 'verify_email') })).status).toBe(200);
  return { get: (p: string) => request(app).get(p).set('Cookie', cookies), send };
}
const queued = (phone: string) => platform(c => c.query(`SELECT body, origin FROM sms_messages WHERE phone_number=$1 ORDER BY created_at`, [phone])).then(r => r.rows);

describe.skipIf(!enabled)('two-way SMS, USSD and payment collection (v18)', () => {
  let a: Awaited<ReturnType<typeof session>>; let b: Awaited<ReturnType<typeof session>>;
  let sender: any; let number: any; let group: any; const code = shortCode();

  beforeAll(async () => {
    process.env.APP_BASE_URL = 'https://app.example.test';
    await resetIpRateLimits();
    a = await session('Akwaaba Shop'); b = await session();
    const s = await a.send('post', '/api/v1/sms/sender-ids', { sender: 'AKWAABA', purpose: 'tests' });
    sender = s.body.senderId;
    await platform(c => c.query(`UPDATE sender_ids SET status='approved', approved_at=now() WHERE id=$1`, [sender.id]));
    group = (await a.send('post', '/api/v1/sms/groups', { name: 'Promo list' })).body.group;
  });
  afterAll(async () => { await pool?.end(); });

  describe('two-way SMS', () => {
    it('registers a short code; a second organisation cannot take the same dedicated number', async () => {
      const r = await a.send('post', '/api/v1/sms/inbound-numbers', { number: code, label: 'Main short code' });
      expect(r.status).toBe(201); number = r.body.number;
      expect((await b.send('post', '/api/v1/sms/inbound-numbers', { number: code })).status).toBe(409);
    });
    it('refuses reserved keywords and needs an approved sender for replies', async () => {
      expect((await a.send('post', '/api/v1/sms/keywords', { inboundNumberId: number.id, keyword: 'STOP', action: 'inbox_only' })).status).toBe(400);
      expect((await a.send('post', '/api/v1/sms/keywords', { inboundNumberId: number.id, keyword: 'PROMO', action: 'auto_reply', replyMessage: 'Hi' })).status).toBe(409);
    });
    it('JOIN keyword adds the texter to a group and auto-replies with their name', async () => {
      const k = await a.send('post', '/api/v1/sms/keywords', { inboundNumberId: number.id, keyword: 'join', action: 'join_group', groupId: group.id, replyMessage: 'Welcome {phone}! Reply STOP to leave.', replySenderId: sender.id });
      expect(k.status).toBe(201); expect(k.body.keyword.keyword).toBe('JOIN');
      const from = mtn();
      // Real provider path: shared secret required.
      expect((await request(app).post('/api/v1/webhooks/sms-inbound/mock').send({ from, to: code, text: 'join' })).status).toBe(401);
      const w = await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from: '0' + from.slice(4), to: code, text: 'Join please' });
      expect(w.status).toBe(200); expect(w.body.routed).toBe(true);
      const members = (await a.get(`/api/v1/sms/groups/${group.id}/members`)).body.members;
      expect(members.map((m: any) => m.phone_number)).toContain(from);
      expect(await queued(from)).toEqual([{ body: `Welcome ${from}! Reply STOP to leave.`, origin: 'auto_reply' }]);
      const inbox = (await a.get('/api/v1/sms/inbox')).body;
      expect(inbox.messages[0]).toMatchObject({ from_number: from, keyword: 'JOIN', action_taken: 'join_group' });
      expect(inbox.unread).toBeGreaterThanOrEqual(1);
      expect((await b.get('/api/v1/sms/inbox')).body.messages).toEqual([]);
      // STOP on a dedicated number opts the person out and confirms.
      await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from, to: code, text: 'STOP' });
      const contact = (await a.get(`/api/v1/sms/contacts?q=${encodeURIComponent(from)}`)).body.contacts[0];
      expect(contact.consent_status).toBe('opted_out');
      expect((await queued(from)).at(-1).body).toMatch(/unsubscribed/);
      // Joining again after STOP is refused (they must send START).
      await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from, to: code, text: 'JOIN' });
      expect((await a.get('/api/v1/sms/inbox')).body.messages[0].action_taken).toBe('join_refused_opted_out');
      await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from, to: code, text: 'start' });
      expect((await a.get(`/api/v1/sms/contacts?q=${encodeURIComponent(from)}`)).body.contacts[0].consent_status).toBe('opted_in');
    });
    it('shared short codes route by keyword to the right organisation; simulator is tenant-scoped', async () => {
      const shared = shortCode();
      const na = (await a.send('post', '/api/v1/sms/inbound-numbers', { number: shared, shared: true })).body.number;
      const nb = (await b.send('post', '/api/v1/sms/inbound-numbers', { number: shared, shared: true })).body.number;
      await a.send('post', '/api/v1/sms/keywords', { inboundNumberId: na.id, keyword: 'SHOP', action: 'inbox_only' });
      await b.send('post', '/api/v1/sms/keywords', { inboundNumberId: nb.id, keyword: 'CHURCH', action: 'inbox_only' });
      expect((await b.send('post', '/api/v1/sms/keywords', { inboundNumberId: nb.id, keyword: 'SHOP', action: 'inbox_only' })).status).toBe(409);
      const sim = await b.send('post', '/api/v1/sms/inbound/simulate', { from: '0240000001', to: shared, body: 'church service time?' });
      expect(sim.status).toBe(200); expect(sim.body.inbound.keyword).toBe('CHURCH');
      expect((await b.send('post', '/api/v1/sms/inbound/simulate', { from: '0240000001', to: shared, body: 'shop' })).status).toBe(404);
      const unrouted = await request(app).post('/api/v1/webhooks/sms-inbound/mock').set('X-Webhook-Secret', SECRET).send({ from: '0240000002', to: shared, text: 'hello' });
      expect(unrouted.body.routed).toBe(false);
    });
    it('replies from the inbox', async () => {
      const m = (await a.get('/api/v1/sms/inbox')).body.messages[0];
      const r = await a.send('post', `/api/v1/sms/inbox/${m.id}/reply`, { message: 'Thanks for your message', senderId: sender.id });
      expect(r.status).toBe(201);
    });
  });

  describe('USSD', () => {
    let appId: string; const svc = ussdCode();
    it('creates an app from the starter, rejects invalid flows, simulates a payment', async () => {
      expect((await a.send('post', '/api/v1/ussd/apps', { name: 'Bad', serviceCode: svc, definition: { start: 'x', nodes: { x: { type: 'menu', text: 'Hi', options: [] } } } })).status).toBe(400);
      const r = await a.send('post', '/api/v1/ussd/apps', { name: 'Shop menu', serviceCode: svc });
      expect(r.status).toBe(201); appId = r.body.app.id;
      const sim = (input: string) => a.send('post', `/api/v1/ussd/apps/${appId}/simulate`, { sessionId: 'sim-test-1', msisdn: '0244123456', input });
      expect((await sim('')).body.message).toBe('Welcome to Akwaaba Shop\n1. Make a payment\n2. Opening hours');
      await sim('1'); await sim('40');
      const before = mockCollectRequests.length;
      const done = await sim('1');
      expect(done.body).toMatchObject({ end: true }); expect(done.body.paymentReference).toMatch(/^UCP/);
      expect(mockCollectRequests.slice(before)[0]).toMatchObject({ phone: '+233244123456', network: 'mtn', amount: 40 });
      expect((await sim('1')).body.message).toMatch(/session has ended/);
    });
    it('serves live traffic only when active and only with the webhook secret; codes are unique when live', async () => {
      const call = (body: object, secret = SECRET) => request(app).post('/api/v1/webhooks/ussd/mock').set('X-Webhook-Secret', secret).send(body);
      expect((await call({ sessionId: 'live-1', msisdn: '0244123456', serviceCode: svc, input: '' })).body.message).toBe('This service is not available.');
      expect((await a.send('patch', `/api/v1/ussd/apps/${appId}`, { status: 'active' })).status).toBe(200);
      expect((await call({ sessionId: 'live-1', msisdn: '0244123456', serviceCode: svc, input: '' }, 'wrong-secret')).status).toBe(401);
      const first = await call({ sessionId: 'live-2', msisdn: '0244123456', serviceCode: svc, input: '' });
      expect(first.body).toEqual({ message: 'Welcome to Akwaaba Shop\n1. Make a payment\n2. Opening hours', end: false });
      expect((await call({ sessionId: 'live-2', msisdn: '0244123456', serviceCode: svc, input: '2' })).body).toEqual({ message: 'We are open Monday to Saturday, 8am to 6pm.', end: true });
      const other = (await b.send('post', '/api/v1/ussd/apps', { name: 'Clash', serviceCode: svc })).body.app;
      expect((await b.send('patch', `/api/v1/ussd/apps/${other.id}`, { status: 'active' })).status).toBe(409);
      expect((await b.send('post', `/api/v1/ussd/apps/${appId}/simulate`, { sessionId: 'sim-x-1', input: '' })).status).toBe(404);
    });
  });

  describe('payment collection', () => {
    let inv: any; let link: any;
    it('creates an invoice with instalments and texts the pay link', async () => {
      const r = await a.send('post', '/api/v1/collect/invoices', { customerName: 'Kofi Boateng', customerPhone: '0244555666', description: 'School fees term 1', amount: 300, allowInstallments: true, minInstallment: 100, dueDate: '2026-12-31' });
      expect(r.status).toBe(201); inv = r.body.invoice;
      expect(inv.pay_url).toMatch(/^https:\/\/app\.example\.test\/pay\/[A-Za-z0-9]{12}$/);
      expect((await a.send('post', `/api/v1/collect/invoices/${inv.id}/send`)).status).toBe(200);
      expect((await queued('+233244555666')).at(-1).body).toContain(inv.pay_url);
      expect((await a.send('post', '/api/v1/collect/invoices', { customerName: 'X', description: 'y', amount: 10.555 })).status).toBe(400);
    });
    it('public pay page: shows what is due, enforces instalment rules, and blocks a second prompt while one is pending', async () => {
      const code = inv.public_code;
      const view = (await request(app).get(`/api/v1/public/pay/${code}`)).body;
      expect(view).toMatchObject({ organisation: 'Akwaaba Shop', amountDue: 300, minAmount: 100, fixedAmount: null, payable: true, testMode: true });
      expect((await request(app).post(`/api/v1/public/pay/${code}`).send({ phone: '0244555666', amount: 50 })).status).toBe(400);
      const p1 = await request(app).post(`/api/v1/public/pay/${code}`).send({ phone: '0244555666', amount: 200, name: 'Kofi' });
      expect(p1.status).toBe(201); expect(p1.body.message).toMatch(/MTN MoMo/);
      expect((await request(app).post(`/api/v1/public/pay/${code}`).send({ phone: '0244555666', amount: 200 })).status).toBe(409);
      expect((await request(app).get(`/api/v1/public/pay/${code}/status/${p1.body.reference}`)).body.status).toBe('pending');
      // Provider confirms (signed callback). A second callback changes nothing.
      expect((await request(app).post('/api/v1/webhooks/payments/mock').send({ reference: p1.body.reference, status: 'successful' })).status).toBe(401);
      const cb = await request(app).post('/api/v1/webhooks/payments/mock').set('X-Webhook-Secret', SECRET).send({ reference: p1.body.reference, status: 'successful' });
      expect(cb.body).toEqual({ received: true, changed: true });
      expect((await request(app).post('/api/v1/webhooks/payments/mock').set('X-Webhook-Secret', SECRET).send({ reference: p1.body.reference, status: 'failed' })).body.changed).toBe(false);
      expect((await request(app).get(`/api/v1/public/pay/${code}/status/${p1.body.reference}`)).body.status).toBe('successful');
      const after = (await request(app).get(`/api/v1/public/pay/${code}`)).body;
      expect(after).toMatchObject({ amountPaid: 200, amountDue: 100, status: 'partially_paid', minAmount: 100 });
      expect((await queued('+233244555666')).at(-1)).toMatchObject({ origin: 'receipt' });
      expect((await queued('+233244555666')).at(-1).body).toMatch(/^Payment received: GHS 200\.00 to Akwaaba Shop/);
      // Pay the rest through the test-mode approval.
      const p2 = await request(app).post(`/api/v1/public/pay/${code}`).send({ phone: '0204555666', amount: 100 });
      const pay2 = (await a.get('/api/v1/collect/payments')).body.payments.find((x: any) => x.provider_reference === p2.body.reference);
      expect(pay2.network).toBe('telecel');
      expect((await a.send('post', `/api/v1/collect/payments/${pay2.id}/simulate`, { outcome: 'successful' })).body.status).toBe('successful');
      expect((await request(app).get(`/api/v1/public/pay/${code}`)).body).toMatchObject({ status: 'paid', payable: false });
      expect((await request(app).post(`/api/v1/public/pay/${code}`).send({ phone: '0244555666', amount: 100 })).status).toBe(409);
      // Another organisation cannot see or confirm it.
      expect((await b.send('post', `/api/v1/collect/payments/${pay2.id}/simulate`, { outcome: 'successful' })).status).toBe(404);
    });
    it('payment links: fixed or open amount, can be switched off', async () => {
      link = (await a.send('post', '/api/v1/collect/links', { title: 'Church offering', description: 'Sunday offering' })).body.link;
      const p = await request(app).post(`/api/v1/public/pay/${link.public_code}`).send({ phone: '0574555666', amount: 15 });
      expect(p.status).toBe(201);
      const pay = (await a.get('/api/v1/collect/payments')).body.payments.find((x: any) => x.provider_reference === p.body.reference);
      expect(pay.network).toBe('airteltigo');
      await a.send('post', `/api/v1/collect/payments/${pay.id}/simulate`, { outcome: 'failed' });
      expect((await request(app).get(`/api/v1/public/pay/${link.public_code}/status/${p.body.reference}`)).body.status).toBe('failed');
      // A reference cannot be read through someone else's pay page.
      expect((await request(app).get(`/api/v1/public/pay/${inv.public_code}/status/${p.body.reference}`)).status).toBe(404);
      await a.send('patch', `/api/v1/collect/links/${link.id}`, { active: false });
      expect((await request(app).post(`/api/v1/public/pay/${link.public_code}`).send({ phone: '0574555666', amount: 15 })).status).toBe(409);
      expect((await request(app).get('/api/v1/public/pay/doesnotexist1')).status).toBe(404);
    });
    it('insights: totals, networks, top payers (masked) and returning payers', async () => {
      const r = (await a.get('/api/v1/collect/insights')).body;
      // Successful: 200 + 100 (invoice). Pending: the USSD payment. Failed: the link payment.
      expect(r).toMatchObject({ collected: 300, successfulPayments: 2, pendingPayments: 1, failedPayments: 1, uniquePayers: 2, returningPayers: 0 });
      expect(r.byNetwork.map((x: any) => x.network).sort()).toEqual(['mtn', 'telecel']);
      expect(r.topPayers[0].payer_phone).toMatch(/\*/);
      expect(r.invoices.outstanding).toBe(0);
      expect(r.daily).toHaveLength(14);
    });
  });
});
