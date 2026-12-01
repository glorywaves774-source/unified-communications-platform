/**
 * v20 end to end against the database: Arkesel sending + delivery reports, Hubtel status checks,
 * Paystack charges, signed webhooks and missed-webhook recovery. Provider HTTP is faked.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import request from 'supertest';

const enabled = Boolean(process.env.DATABASE_URL);
const SECRET = 'test-webhook-secret-' + crypto.randomBytes(8).toString('hex');
Object.assign(process.env, {
  PROVIDER_WEBHOOK_SECRET: SECRET, APP_BASE_URL: 'https://textora.example.test',
  ARKESEL_API_KEY: 'ark-test-key', HUBTEL_SMS_CLIENT_ID: 'hub-id', HUBTEL_SMS_CLIENT_SECRET: 'hub-secret',
  PAYSTACK_SECRET_KEY: 'sk_test_' + crypto.randomBytes(8).toString('hex'), PAYSTACK_RECEIPT_EMAIL: 'payments@textora.example.test',
});
const { createApp } = await import('../src/app.js');
const { runDispatchOnce } = await import('../src/messaging.js');
const { receiptToken, runHubtelReceiptsOnce, setProviderHttpForTests } = await import('../src/sms-providers.js');
const { runPaystackReconcileOnce } = await import('../src/engagement.js');
const { latestEmailToken, resetIpRateLimits } = await import('./helpers.js');

const app = enabled ? createApp() : (undefined as any);
const pool = enabled ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 }) : (undefined as any);
const unique = () => crypto.randomBytes(4).toString('hex');
const RUN = crypto.randomBytes(3).toString('hex');           // provider ids differ on every run
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];

type Call = { url: string; method: string; body: any };
const calls: Call[] = [];
let reply: (c: Call) => { status: number; body: any } = () => ({ status: 500, body: {} });
setProviderHttpForTests(async (url, init) => { const c = { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined }; calls.push(c); return reply(c); });

async function platform<T>(fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query(`SELECT set_config('app.is_platform_owner','true',true)`); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function session(org: string) {
  const email = `prov-${unique()}@example.test`;
  const c = await request(app).get('/api/v1/auth/csrf');
  let token = c.headers['x-csrf-token']; const csrf = c.headers['set-cookie'][0].split(';')[0];
  const reg = await request(app).post('/api/v1/auth/register').set('Cookie', csrf).set('X-CSRF-Token', token).set('Origin', ORIGIN)
    .send({ email, password: 'provider-password-1', fullName: 'Provider Tester', organisationName: org });
  expect(reg.status).toBe(201);
  token = reg.headers['x-csrf-token'];
  const cookies = reg.headers['set-cookie'].map((s: string) => s.split(';')[0]).join('; ');
  const send = (m: 'post' | 'patch', path: string, body: object = {}) => (request(app) as any)[m](path).set('Cookie', cookies).set('X-CSRF-Token', token).set('Origin', ORIGIN).send(body);
  expect((await send('post', '/api/v1/auth/email/verify', { token: await latestEmailToken(email, 'verify_email') })).status).toBe(200);
  const tenant = (await platform(x => x.query(`SELECT id FROM tenants WHERE display_name=$1 ORDER BY created_at DESC LIMIT 1`, [org]))).rows[0].id;
  return { send, tenant, get: (path: string) => request(app).get(path).set('Cookie', cookies) };
}
const queueMessage = (tenant: string, provider: string, phone: string, status = 'queued', providerMessageId: string | null = null) => platform(async c => {
  const p = (await c.query(`SELECT id FROM sms_providers WHERE code=$1`, [provider])).rows[0].id;
  return (await c.query(`INSERT INTO sms_messages(tenant_id,provider_id,phone_number,sender,body,status,queued_at,origin,provider_message_id,submitted_at)
    VALUES($1,$2,$3,'TEXTORA','Hello from the provider test',$4,now(),'api',$5,CASE WHEN $4='accepted' THEN now() - interval '3 minutes' END) RETURNING id`, [tenant, p, phone, status, providerMessageId])).rows[0].id as string;
});
const message = (id: string) => platform(c => c.query(`SELECT status, provider_message_id, error_code, delivered_at, failed_at FROM sms_messages WHERE id=$1`, [id])).then(r => r.rows[0]);

describe.skipIf(!enabled)('real providers end to end (v20)', () => {
  let org: Awaited<ReturnType<typeof session>>;
  beforeAll(async () => { await resetIpRateLimits(); org = await session(`Provider Org ${unique()}`); });
  afterAll(async () => { setProviderHttpForTests(); await pool?.end(); });

  it('the go-live checklist is for the Platform Owner only', async () => {
    expect((await request(app).get('/api/v1/admin/readiness')).status).toBe(401);
    const r = await org.get('/api/v1/admin/readiness');
    expect(r.status).toBe(403);                                        // an organisation admin is not the Platform Owner
  });

  describe('Arkesel', () => {
    it('dispatch sends through Arkesel and stores its message id', async () => {
      const id = await queueMessage(org.tenant, 'arkesel', '+233241110001');
      calls.length = 0;
      reply = () => ({ status: 200, body: { status: 'success', data: [{ recipient: '233241110001', id: `ark-e2e-1-${RUN}` }] } });
      const r = await runDispatchOnce(pool);
      expect(r.accepted).toBeGreaterThanOrEqual(1);
      const sent = calls.find(c => c.url.includes('arkesel') && c.body.recipients[0] === '233241110001')!;
      expect(sent.body.callback_url).toBe(`https://textora.example.test/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}`);
      expect(await message(id)).toMatchObject({ status: 'accepted', provider_message_id: `ark-e2e-1-${RUN}` });
    });
    it('a delivery report with the right token marks it delivered; without it nothing changes', async () => {
      const id = await queueMessage(org.tenant, 'arkesel', '+233241110002', 'accepted', `ark-e2e-2-${RUN}`);
      expect((await request(app).get(`/api/v1/webhooks/sms/arkesel?sms_id=ark-e2e-2-${RUN}&status=DELIVERED`)).status).toBe(401);
      expect((await request(app).get(`/api/v1/webhooks/sms/arkesel?token=wrong&sms_id=ark-e2e-2-${RUN}&status=DELIVERED`)).status).toBe(401);
      expect((await message(id)).status).toBe('accepted');
      const ok = await request(app).get(`/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}&sms_id=ark-e2e-2-${RUN}&status=DELIVERED`);
      expect(ok.status).toBe(200); expect(ok.body).toEqual({ received: true, recorded: true });
      const m = await message(id); expect(m.status).toBe('delivered'); expect(m.delivered_at).not.toBeNull();
      // A late "not delivered" report does not undo a delivery; the report is still kept.
      await request(app).get(`/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}&sms_id=ark-e2e-2-${RUN}&status=NOT_DELIVERED`);
      expect((await message(id)).status).toBe('delivered');
      const receipts = await platform(c => c.query(`SELECT count(*)::int n FROM sms_delivery_receipts r JOIN sms_messages m ON m.id=r.message_id WHERE m.id=$1`, [id]));
      expect(receipts.rows[0].n).toBe(2);
    });
    it('failed reports record a reason; POST works without a CSRF token; unknown ids are acknowledged', async () => {
      const id = await queueMessage(org.tenant, 'arkesel', '+233241110003', 'accepted', `ark-e2e-3-${RUN}`);
      const r = await request(app).post(`/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}`).send({ sms_id: `ark-e2e-3-${RUN}`, status: 'NOT_DELIVERED' });
      expect(r.status).toBe(200);
      expect(await message(id)).toMatchObject({ status: 'failed', error_code: 'arkesel_not_delivered' });
      expect((await request(app).get(`/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}&sms_id=never-sent&status=DELIVERED`)).body).toEqual({ received: true, recorded: false });
      expect((await request(app).get(`/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}&sms_id=x&status=BOGUS`)).status).toBe(400);
    });
    it('the generic JSON format still works with the shared secret header', async () => {
      const id = await queueMessage(org.tenant, 'mock', '+233241110004', 'accepted', `MOCK-E2E-4-${RUN}`);
      expect((await request(app).post('/api/v1/webhooks/sms/mock').send({ providerMessageId: `MOCK-E2E-4-${RUN}`, status: 'delivered' })).status).toBe(401);
      const okMock = await request(app).post('/api/v1/webhooks/sms/mock').set('X-Webhook-Secret', SECRET).send({ providerMessageId: `MOCK-E2E-4-${RUN}`, status: 'delivered' });
      expect(okMock.status, JSON.stringify(okMock.body)).toBe(200); expect(okMock.body).toEqual({ received: true, recorded: true });
      expect((await message(id)).status).toBe('delivered');
    });
  });

  describe('Hubtel', () => {
    it('dispatch sends through Hubtel, then the status check records delivery', async () => {
      const id = await queueMessage(org.tenant, 'hubtel', '+233201110005');
      reply = c => c.method === 'POST' ? { status: 201, body: { messageId: `hub-e2e-5-${RUN}`, status: 0, rate: 0.02 } } : { status: 200, body: { data: { status: 'Delivered' } } };
      await runDispatchOnce(pool);
      expect(await message(id)).toMatchObject({ status: 'accepted', provider_message_id: `hub-e2e-5-${RUN}` });
      await platform(c => c.query(`UPDATE sms_messages SET submitted_at=now() - interval '3 minutes' WHERE id=$1`, [id]));
      calls.length = 0;
      const r = await runHubtelReceiptsOnce(pool);
      expect(r.updated).toBeGreaterThanOrEqual(1);
      expect(calls.some(c => c.method === 'GET' && c.url === `https://sms.hubtel.com/v1/messages/hub-e2e-5-${RUN}`)).toBe(true);
      expect((await message(id)).status).toBe('delivered');
      // Checked recently: not asked again straight away.
      calls.length = 0; await runHubtelReceiptsOnce(pool);
      expect(calls.some(c => c.url.endsWith(`/hub-e2e-5-${RUN}`))).toBe(false);
    });
  });

  describe('Paystack', () => {
    let link: any;
    const sign = (body: string) => crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY!).update(body).digest('hex');
    const webhook = (payload: object, signature?: string) => { const body = JSON.stringify(payload); return request(app).post('/api/v1/webhooks/paystack').set('Content-Type', 'application/json').set('X-Paystack-Signature', signature ?? sign(body)).send(body); };
    const collection = (ref: string) => platform(c => c.query(`SELECT status, failure_reason, provider_code FROM collections WHERE provider_reference=$1`, [ref])).then(r => r.rows[0]);
    const pay = async (phone: string, amount: number) => {
      reply = () => ({ status: 200, body: { status: true, data: { status: 'pay_offline', display_text: 'Approve on your phone' } } });
      calls.length = 0;
      const r = await request(app).post(`/api/v1/public/pay/${link.public_code}`).send({ phone, amount });
      expect(r.status).toBe(201);
      return { ref: r.body.reference as string, charge: calls.find(c => c.url === 'https://api.paystack.co/charge')! };
    };

    beforeAll(async () => {
      process.env.COLLECTIONS_PROVIDER = 'paystack';
      link = (await org.send('post', '/api/v1/collect/links', { title: 'Paystack test' })).body.link;
      expect(link.public_code).toBeTruthy();
    });
    afterAll(() => { delete process.env.COLLECTIONS_PROVIDER; });

    it('the pay page charges through Paystack in pesewas with the local number', async () => {
      const view = (await request(app).get(`/api/v1/public/pay/${link.public_code}`)).body;
      expect(view.testMode).toBe(false);
      const { ref, charge } = await pay('0241110006', 25);
      expect(charge.body).toMatchObject({ email: 'payments@textora.example.test', amount: '2500', currency: 'GHS', reference: ref, mobile_money: { phone: '0241110006', provider: 'mtn' } });
      expect(await collection(ref)).toMatchObject({ status: 'pending', provider_code: 'paystack' });
    });
    it('a signed charge.success webhook settles it once; a bad signature is refused', async () => {
      const { ref } = await pay('0241110007', 40);
      expect((await webhook({ event: 'charge.success', data: { reference: ref, status: 'success', amount: 4000, currency: 'GHS' } }, 'f'.repeat(128))).status).toBe(401);
      expect((await collection(ref)).status).toBe('pending');
      const ok = await webhook({ event: 'charge.success', data: { reference: ref, status: 'success', amount: 4000, currency: 'GHS' } });
      expect(ok.status).toBe(200); expect(ok.body.changed).toBe(true);
      expect((await collection(ref)).status).toBe('successful');
      expect((await webhook({ event: 'charge.success', data: { reference: ref, status: 'success', amount: 4000, currency: 'GHS' } })).body.changed).toBe(false);
    });
    it('a success for a different amount is held for review, not counted', async () => {
      const { ref } = await pay('0241110008', 30);
      const r = await webhook({ event: 'charge.success', data: { reference: ref, status: 'success', amount: 300, currency: 'GHS' } });
      expect(r.status).toBe(200);
      expect(await collection(ref)).toMatchObject({ status: 'pending', failure_reason: 'amount_mismatch_review' });
    });
    it('a missed webhook is caught up by asking Paystack; stale unapproved prompts fail', async () => {
      const a = await pay('0241110009', 15); const b = await pay('0241110010', 15);
      await platform(c => c.query(`UPDATE collections SET created_at=now() - interval '5 minutes' WHERE provider_reference=$1`, [a.ref]));
      await platform(c => c.query(`UPDATE collections SET created_at=now() - interval '40 minutes' WHERE provider_reference=$1`, [b.ref]));
      reply = c => c.url.endsWith(a.ref) ? { status: 200, body: { status: true, data: { status: 'success', amount: 1500, currency: 'GHS' } } }
        : { status: 200, body: { status: true, data: { status: 'ongoing' } } };
      const r = await runPaystackReconcileOnce(pool);
      expect(r.settled).toBeGreaterThanOrEqual(2);
      expect((await collection(a.ref)).status).toBe('successful');
      expect(await collection(b.ref)).toMatchObject({ status: 'failed', failure_reason: 'not_approved_in_time' });
    });
  });
});
