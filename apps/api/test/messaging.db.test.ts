/**
 * v17 messaging features modelled on what Ghanaian bulk-SMS platforms offer:
 * groups, templates + merge fields, scheduling/recurrence, birthday automation,
 * unsubscribe links, campaign reports/CSV, developer API keys, OTP API, dispatcher.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { mockOutbox, optOutToken, runBirthdaysOnce, runDispatchOnce, runSchedulerOnce } from '../src/messaging.js';
import { latestEmailToken, resetIpRateLimits } from './helpers.js';

const enabled = Boolean(process.env.DATABASE_URL);
const app = enabled ? createApp() : (undefined as any);
const pool = enabled ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 }) : (undefined as any);
const unique = () => crypto.randomBytes(4).toString('hex');
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];
const phone = () => '+23324' + String(crypto.randomInt(1000000, 9999999));

async function asPlatform<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query(`SELECT set_config('app.is_platform_owner','true',true)`); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

async function session() {
  const email = `msg-${unique()}@example.test`;
  const c = await request(app).get('/api/v1/auth/csrf');
  let token = c.headers['x-csrf-token']; const csrfCookie = c.headers['set-cookie'][0].split(';')[0];
  const reg = await request(app).post('/api/v1/auth/register').set('Cookie', csrfCookie).set('X-CSRF-Token', token).set('Origin', ORIGIN)
    .send({ email, password: 'messaging-password-1', fullName: 'Messaging Tester', organisationName: `Org ${unique()}` });
  expect(reg.status).toBe(201);
  token = reg.headers['x-csrf-token'];
  const cookies = reg.headers['set-cookie'].map((s: string) => s.split(';')[0]).join('; ');
  const send = (m: 'post' | 'patch' | 'delete', path: string, body: object = {}) => (request(app) as any)[m](path).set('Cookie', cookies).set('X-CSRF-Token', token).set('Origin', ORIGIN).send(body);
  expect((await send('post', '/api/v1/auth/email/verify', { token: await latestEmailToken(email, 'verify_email') })).status).toBe(200);
  const tenantId = reg.body.tenant?.id ?? reg.body.organisation?.id ?? reg.body.user?.activeTenantId;
  return { get: (path: string) => request(app).get(path).set('Cookie', cookies), send, tenantId };
}

async function approvedSender(s: Awaited<ReturnType<typeof session>>, name = 'UCPTEST') {
  const r = await s.send('post', '/api/v1/sms/sender-ids', { sender: name, purpose: 'Automated test notifications' });
  expect(r.status).toBe(201);
  const id = r.body.senderId.id;
  await asPlatform(c => c.query(`UPDATE sender_ids SET status='approved', approved_at=now() WHERE id=$1`, [id]));
  return { id, sender: name };
}

describe.skipIf(!enabled)('messaging features (v17)', () => {
  let a: Awaited<ReturnType<typeof session>>; let b: Awaited<ReturnType<typeof session>>;
  let sender: { id: string; sender: string };
  const contacts: Record<string, any> = {};

  beforeAll(async () => {
    process.env.APP_BASE_URL = 'https://app.example.test';
    await resetIpRateLimits();
    a = await session(); b = await session();
    sender = await approvedSender(a);
    for (const [key, body] of Object.entries({
      ama: { phoneNumber: '0' + phone().slice(4), firstName: 'Ama', lastName: 'Mensah', customFields: { plan: 'Gold' }, consentStatus: 'opted_in' },
      kofi: { phoneNumber: phone(), fullName: 'Kofi Boateng', consentStatus: 'opted_in' },
      yaw: { phoneNumber: phone(), fullName: 'Yaw Opted', consentStatus: 'opted_out' },
    })) {
      const r = await a.send('post', '/api/v1/sms/contacts', body);
      expect(r.status).toBe(201); contacts[key] = r.body.contact;
    }
  });
  afterAll(async () => { await pool?.end(); });

  it('normalises Ghanaian local numbers and stores first/last name', () => {
    expect(contacts.ama.phone_number).toMatch(/^\+233\d{9}$/);
    expect(contacts.ama.first_name).toBe('Ama');
    expect(contacts.ama.full_name).toBe('Ama Mensah');
  });

  it('manages contact groups with tenant isolation', async () => {
    const g = await a.send('post', '/api/v1/sms/groups', { name: 'VIP customers' });
    expect(g.status).toBe(201);
    expect((await a.send('post', '/api/v1/sms/groups', { name: 'VIP customers' })).status).toBe(409);
    const add = await a.send('post', `/api/v1/sms/groups/${g.body.group.id}/members`, { contactIds: [contacts.ama.id, contacts.kofi.id, contacts.yaw.id] });
    expect(add.body.added).toBe(3);
    const list = await a.get('/api/v1/sms/groups');
    const row = list.body.groups.find((x: any) => x.id === g.body.group.id);
    expect(row.member_count).toBe(3); expect(row.reachable_count).toBe(2);
    // Another organisation can neither see nor change it.
    expect((await b.get('/api/v1/sms/groups')).body.groups.find((x: any) => x.id === g.body.group.id)).toBeUndefined();
    expect((await b.send('post', `/api/v1/sms/groups/${g.body.group.id}/members`, { contactIds: [contacts.ama.id] })).status).toBe(404);
    expect((await b.send('delete', `/api/v1/sms/groups/${g.body.group.id}`)).status).toBe(404);
    contacts.group = g.body.group;
  });

  it('saves templates and previews merge fields and segment counts', async () => {
    const t = await a.send('post', '/api/v1/sms/templates', { name: 'Promo', body: 'Hi {first_name}, your {custom.plan} plan renews soon.' });
    expect(t.status).toBe(201);
    expect(t.body.template.variables).toEqual(['first_name', 'custom.plan']);
    const p = await a.send('post', '/api/v1/sms/templates/preview', { body: 'Hi {first_name}, your {custom.plan} plan.', contactId: contacts.ama.id });
    expect(p.body.rendered).toBe('Hi Ama, your Gold plan.');
    expect(p.body.segments).toMatchObject({ encoding: 'GSM-7', segments: 1 });
    const long = await a.send('post', '/api/v1/sms/templates/preview', { body: 'x'.repeat(161) });
    expect(long.body.segments.segments).toBe(2);
    const uni = await a.send('post', '/api/v1/sms/templates/preview', { body: 'Akwaaba 🙂' });
    expect(uni.body.segments.encoding).toBe('UCS-2');
    contacts.template = t.body.template;
  });

  it('sends a personalised campaign to a group, skips opted-out, adds opt-out links, dispatches and reports', async () => {
    const c = await a.send('post', '/api/v1/sms/campaigns', { name: 'Renewal', templateId: contacts.template.id, senderId: sender.id, groupIds: [contacts.group.id], includeOptOutLink: true });
    expect(c.status).toBe(201); expect(c.body.eligibleRecipients).toBe(2);
    const s = await a.send('post', `/api/v1/sms/campaigns/${c.body.campaign.id}/send`);
    expect(s.status).toBe(200); expect(s.body.queued).toBe(2);
    const msgs = (await pool.query(`SELECT body, phone_number FROM sms_messages WHERE campaign_id=$1`, [c.body.campaign.id])).rows;
    // (RLS hides the rows from a context-less connection, so read through the API instead.)
    expect(msgs.length).toBe(0);
    const before = mockOutbox.length;
    const d = await runDispatchOnce(pool as any);
    expect(d.accepted).toBeGreaterThanOrEqual(2);
    const sent = mockOutbox.slice(before).filter(m => m.sender === sender.sender);
    const ama = sent.find(m => m.to === contacts.ama.phone_number)!;
    expect(ama.text).toMatch(/^Hi Ama, your Gold plan renews soon\.\nOpt out: https:\/\/app\.example\.test\/u\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(sent.find(m => m.to === contacts.yaw.phone_number)).toBeUndefined();
    const rep = await a.get(`/api/v1/sms/campaigns/${c.body.campaign.id}/report`);
    expect(rep.status).toBe(200);
    expect(rep.body.totals).toMatchObject({ messages: 2, accepted: 2, delivered: 0 });
    expect(rep.body.deliveryRate).toBe(0); // accepted is not delivered
    const csv = await a.get(`/api/v1/sms/campaigns/${c.body.campaign.id}/report.csv`);
    expect(csv.status).toBe(200); expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n').filter(Boolean).length).toBe(3);
    expect((await b.get(`/api/v1/sms/campaigns/${c.body.campaign.id}/report`)).status).toBe(404);
  });

  it('opt-out link unsubscribes the contact; forged links are refused', async () => {
    const token = optOutToken(contacts.kofi.id);
    const bad = await request(app).post('/api/v1/public/unsubscribe').send({ token: token.slice(0, -2) + (token.endsWith('AA') ? 'AB' : 'AA') });
    expect(bad.status).toBe(400);
    const ok = await request(app).post('/api/v1/public/unsubscribe').send({ token });
    expect(ok.status).toBe(200); expect(ok.body.unsubscribed).toBe(true);
    expect(ok.body.phone).not.toBe(contacts.kofi.phone_number);
    const list = await a.get(`/api/v1/sms/contacts?q=${encodeURIComponent(contacts.kofi.phone_number)}`);
    expect(list.body.contacts[0].consent_status).toBe('opted_out');
  });

  it('schedules recurring campaigns, runs them when due, and allows cancel', async () => {
    const extra = (await a.send('post', '/api/v1/sms/contacts', { phoneNumber: phone(), fullName: 'Esi Weekly', consentStatus: 'opted_in' })).body.contact;
    expect((await a.send('post', '/api/v1/sms/campaigns', { name: 'Bad', message: 'x', senderId: sender.id, contactIds: [extra.id], recurrence: 'weekly' })).status).toBe(400);
    const when = new Date(Date.now() + 3600_000).toISOString();
    const c = await a.send('post', '/api/v1/sms/campaigns', { name: 'Weekly tip', message: 'Tip for {name}', senderId: sender.id, contactIds: [extra.id], scheduledAt: when, recurrence: 'weekly' });
    expect(c.status).toBe(201); expect(c.body.campaign.status).toBe('scheduled');
    const notYet = await runSchedulerOnce(pool as any, new Date());
    expect(notYet.campaigns).toBe(0);
    const r = await runSchedulerOnce(pool as any, new Date(Date.now() + 2 * 3600_000));
    expect(r.campaigns).toBeGreaterThanOrEqual(1);
    const list = (await a.get('/api/v1/sms/campaigns')).body.campaigns.find((x: any) => x.id === c.body.campaign.id);
    expect(list.status).toBe('scheduled'); expect(list.run_count).toBe(1);
    expect(new Date(list.scheduled_at).getTime() - new Date(when).getTime()).toBe(7 * 86400_000);
    expect((await a.send('post', `/api/v1/sms/campaigns/${c.body.campaign.id}/cancel`)).status).toBe(200);
    expect((await a.send('post', `/api/v1/sms/campaigns/${c.body.campaign.id}/cancel`)).status).toBe(409);
  });

  it('sends birthday greetings once per day', async () => {
    const today = new Date();
    const dob = `1990-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
    const bday = (await a.send('post', '/api/v1/sms/contacts', { phoneNumber: phone(), firstName: 'Abena', dateOfBirth: dob, consentStatus: 'opted_in' })).body.contact;
    const au = await a.send('post', '/api/v1/sms/automations', { name: 'Birthdays', message: 'Happy birthday {first_name}!', senderId: sender.id, sendHour: 0 });
    expect(au.status).toBe(201);
    const before = mockOutbox.length;
    const first = await runBirthdaysOnce(pool as any, today);
    expect(first.runs).toBeGreaterThanOrEqual(1);
    const again = await runBirthdaysOnce(pool as any, today);
    const list = (await a.get('/api/v1/sms/automations')).body.automations[0];
    expect(list.recent_runs[0].recipients).toBe(1);
    await runDispatchOnce(pool as any);
    expect(mockOutbox.slice(before).filter(m => m.to === bday.phone_number).map(m => m.text)).toEqual(['Happy birthday Abena!']);
    expect(again.messages).toBe(0);
  });

  it('issues API keys shown once, enforces scopes, and sends SMS through the developer API', async () => {
    const k = await a.send('post', '/api/v1/developer/keys', { name: 'Website', scopes: ['sms:send', 'sms:read'] });
    expect(k.status).toBe(201); expect(k.body.secret).toMatch(/^ucp_[0-9a-f]{8}_/);
    const keys = (await a.get('/api/v1/developer/keys')).body.keys;
    expect(JSON.stringify(keys)).not.toContain(k.body.secret);
    const auth = { Authorization: `Bearer ${k.body.secret}` };
    expect((await request(app).get('/api/v1/dev/whoami')).status).toBe(401);
    expect((await request(app).get('/api/v1/dev/whoami').set(auth)).status).toBe(200);
    // No cookie or CSRF token needed for API-key calls.
    const s = await request(app).post('/api/v1/dev/sms/send').set(auth).send({ to: [contacts.ama.phone_number, 'not-a-number', contacts.yaw.phone_number], sender: sender.sender, message: 'API hello' });
    expect(s.status).toBe(202); expect(s.body.queued).toBe(1);
    expect(s.body.rejected.invalid).toEqual(['not-a-number']); expect(s.body.rejected.optedOut).toEqual([contacts.yaw.phone_number]);
    expect((await request(app).post('/api/v1/dev/sms/send').set(auth).send({ to: contacts.ama.phone_number, sender: 'NOTMINE', message: 'x' })).status).toBe(409);
    await runDispatchOnce(pool as any);
    const st = await request(app).get(`/api/v1/dev/sms/messages/${s.body.messages[0].messageId}`).set(auth);
    expect(st.body.message.status).toBe('accepted');
    expect((await request(app).post('/api/v1/dev/otp/send').set(auth).send({ phone: contacts.ama.phone_number, sender: sender.sender })).status).toBe(403);
    // Revoked keys stop working immediately.
    expect((await a.send('delete', `/api/v1/developer/keys/${k.body.key.id}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/dev/whoami').set(auth)).status).toBe(401);
  });

  it('OTP: sends a code, never stores it in clear, verifies once, locks after 5 wrong tries', async () => {
    const k = (await a.send('post', '/api/v1/developer/keys', { name: 'OTP', scopes: ['otp:send', 'otp:verify'] })).body.secret;
    const auth = { Authorization: `Bearer ${k}` }; const to = phone();
    const before = mockOutbox.length;
    const s = await request(app).post('/api/v1/dev/otp/send').set(auth).send({ phone: to, sender: sender.sender });
    expect(s.status).toBe(201);
    const code = /(\d{6})/.exec(mockOutbox.slice(before).find(m => m.to === to)!.text)![1];
    const stored = await asPlatform(c => c.query(`SELECT m.body, o.code_hash FROM otp_requests o JOIN sms_messages m ON m.id=o.message_id WHERE o.id=$1`, [s.body.otpId]));
    expect(stored.rows[0].body).not.toContain(code); expect(stored.rows[0].code_hash).not.toContain(code);
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await request(app).post('/api/v1/dev/otp/verify').set(auth).send({ otpId: s.body.otpId, code: wrong })).body).toMatchObject({ verified: false, reason: 'incorrect_code', attemptsRemaining: 4 });
    expect((await request(app).post('/api/v1/dev/otp/verify').set(auth).send({ otpId: s.body.otpId, code })).body.verified).toBe(true);
    expect((await request(app).post('/api/v1/dev/otp/verify').set(auth).send({ otpId: s.body.otpId, code })).body.verified).toBe(false);
    const s2 = await request(app).post('/api/v1/dev/otp/send').set(auth).send({ phone: to, sender: sender.sender });
    for (let i = 0; i < 5; i++) await request(app).post('/api/v1/dev/otp/verify').set(auth).send({ otpId: s2.body.otpId, code: '999999' === code ? '888888' : '999999' });
    const c2 = /(\d{6})/.exec(mockOutbox.filter(m => m.to === to).at(-1)!.text)![1];
    expect((await request(app).post('/api/v1/dev/otp/verify').set(auth).send({ otpId: s2.body.otpId, code: c2 })).body.reason).toBe('expired_used_or_locked');
    // Per-number limit: 3 codes per 10 minutes.
    await request(app).post('/api/v1/dev/otp/send').set(auth).send({ phone: to, sender: sender.sender });
    expect((await request(app).post('/api/v1/dev/otp/send').set(auth).send({ phone: to, sender: sender.sender })).status).toBe(429);
  });
});
