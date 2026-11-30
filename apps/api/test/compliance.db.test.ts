/**
 * Compliance register (master spec §14). Tests use their own TEST-* requirement so the nine
 * seeded launch requirements are never modified.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { latestEmailToken, resetIpRateLimits } from './helpers.js';

const enabled = Boolean(process.env.DATABASE_URL);
const app = enabled ? createApp() : (undefined as any);
const pool = enabled ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 }) : (undefined as any);
const unique = () => crypto.randomBytes(4).toString('hex');
const ORIGIN = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];
const SEEDED = ['NCA-SERVICES', 'NCA-SMS-AGGREGATION', 'NCA-VOICE-IVR', 'NCA-NUMBERING', 'CARRIER-AGREEMENTS', 'DPC-REGISTRATION', 'PAYMENT-MERCHANT', 'CONSENT-OPTOUT', 'EQUIPMENT-NETWORK'];

async function session(opts: { owner?: boolean } = {}) {
  const email = `${opts.owner ? 'owner' : 'tenant'}-${unique()}@example.test`;
  const saved = process.env.PLATFORM_OWNER_EMAIL;
  if (opts.owner) process.env.PLATFORM_OWNER_EMAIL = email;
  const c = await request(app).get('/api/v1/auth/csrf');
  let token = c.headers['x-csrf-token']; const csrfCookie = c.headers['set-cookie'][0].split(';')[0];
  const reg = await request(app).post('/api/v1/auth/register').set('Cookie', csrfCookie).set('X-CSRF-Token', token).set('Origin', ORIGIN)
    .send({ email, password: 'compliance-password-1', fullName: 'Compliance Tester', organisationName: `Org ${unique()}` });
  process.env.PLATFORM_OWNER_EMAIL = saved;
  expect(reg.status).toBe(201);
  token = reg.headers['x-csrf-token'];
  const cookies = reg.headers['set-cookie'].map((s: string) => s.split(';')[0]).join('; ');
  const send = (m: 'post' | 'patch', path: string, body: object) => (request(app) as any)[m](path).set('Cookie', cookies).set('X-CSRF-Token', token).set('Origin', ORIGIN).send(body);
  expect((await send('post', '/api/v1/auth/email/verify', { token: await latestEmailToken(email, 'verify_email') })).status).toBe(200);
  return { get: (path: string) => request(app).get(path).set('Cookie', cookies), send };
}

describe.skipIf(!enabled)('compliance register', () => {
  let owner: Awaited<ReturnType<typeof session>>; let tenant: Awaited<ReturnType<typeof session>>; let reqId: string;
  beforeAll(async () => {
    await resetIpRateLimits();
    owner = await session({ owner: true }); tenant = await session();
    reqId = (await pool.query(`INSERT INTO compliance_requirements(code,title,authority,category,description) VALUES($1,'Test requirement','Test authority','licensing','Created by automated tests') RETURNING id`, [`TEST-${unique()}`])).rows[0].id;
  });
  afterAll(async () => {
    // Remove this run's TEST requirement so a developer's register never fills with test data.
    // (Its audit events remain: the audit log is append-only by design.)
    if (reqId) {
      await pool.query('DELETE FROM compliance_evidence WHERE requirement_id=$1', [reqId]);
      await pool.query('DELETE FROM compliance_requirements WHERE id=$1', [reqId]);
    }
    await pool?.end();
  });

  it('is invisible to non-owners (403 on read and write)', async () => {
    expect((await tenant.get('/api/v1/admin/compliance')).status).toBe(403);
    expect((await tenant.get(`/api/v1/admin/compliance/${reqId}`)).status).toBe(403);
    expect((await tenant.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'submitted' })).status).toBe(403);
    expect((await tenant.send('post', `/api/v1/admin/compliance/${reqId}/evidence`, { title: 'x', documentReference: 'y' })).status).toBe(403);
  });

  it('lists the nine seeded launch requirements, none pre-approved, and reports not launch-ready', async () => {
    const r = await owner.get('/api/v1/admin/compliance');
    expect(r.status).toBe(200);
    const codes = r.body.requirements.map((x: any) => x.code);
    for (const c of SEEDED) expect(codes).toContain(c);
    for (const x of r.body.requirements.filter((x: any) => SEEDED.includes(x.code))) expect(x.status).not.toBe('approved');
    expect(r.body.readyForCommercialLaunch).toBe(false);
    expect(r.body.summary.launchBlockers).toBeGreaterThanOrEqual(9);
  });

  it('refuses approval without evidence, a reference number and an approval date', async () => {
    let r = await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'approved', referenceNumber: 'REF-1', approvedAt: '2026-11-01' });
    expect(r.status).toBe(400); expect(r.body.message).toMatch(/evidence/i);
    expect((await owner.send('post', `/api/v1/admin/compliance/${reqId}/evidence`, { title: 'Licence', documentReference: 'Drive/Compliance/licence.pdf', documentSha256: 'not-a-hash' })).status).toBe(400);
    const ev = await owner.send('post', `/api/v1/admin/compliance/${reqId}/evidence`, { title: 'Signed licence', documentReference: 'Drive/Compliance/licence.pdf', documentSha256: 'a'.repeat(64) });
    expect(ev.status).toBe(201);
    r = await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'approved' });
    expect(r.status).toBe(400); expect(r.body.message).toMatch(/reference number/i);
    r = await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'approved', referenceNumber: 'NCA/TEST/001', approvedAt: '2026-11-01', expiresAt: '2026-10-01' });
    expect(r.status).toBe(400); expect(r.body.message).toMatch(/expiry/i);
    r = await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'approved', referenceNumber: 'NCA/TEST/001', approvedAt: '2026-11-01', responsibleOfficer: 'Compliance Officer' });
    expect(r.status).toBe(200); expect(r.body.requirement.status).toBe('approved');
  });

  it('flags expiring-soon and expired approvals and overdue actions', async () => {
    const soon = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
    await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { expiresAt: soon });
    let d = (await owner.get(`/api/v1/admin/compliance/${reqId}`)).body.requirement;
    expect(d.expiring_soon).toBe(true); expect(d.expired).toBe(false);
    await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { approvedAt: '2025-01-01', expiresAt: '2025-06-01' });
    d = (await owner.get(`/api/v1/admin/compliance/${reqId}`)).body.requirement;
    expect(d.expired).toBe(true);
    const a = await owner.send('post', `/api/v1/admin/compliance/${reqId}/actions`, { description: 'Submit renewal', owner: 'Compliance Officer', dueDate: '2025-07-01' });
    expect(a.status).toBe(201);
    d = (await owner.get(`/api/v1/admin/compliance/${reqId}`)).body;
    expect(d.requirement.overdue_actions).toBe(1);
    expect((await owner.send('patch', `/api/v1/admin/compliance/actions/${a.body.action.id}`, { status: 'done' })).status).toBe(200);
    d = (await owner.get(`/api/v1/admin/compliance/${reqId}`)).body;
    expect(d.requirement.overdue_actions).toBe(0);
  });

  it('requires a written reason for not-applicable, validates input, and records an audit history', async () => {
    expect((await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'not_applicable', notes: 'n/a' })).status).toBe(400);
    expect((await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'made_up' })).status).toBe(400);
    expect((await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { expiresAt: '31/12/2026' })).status).toBe(400);
    expect((await owner.send('patch', `/api/v1/admin/compliance/${reqId}`, { status: 'not_applicable', notes: 'We will not offer virtual numbers in phase one; revisit for phase two.' })).status).toBe(200);
    const h = (await owner.get(`/api/v1/admin/compliance/${reqId}`)).body.history.map((x: any) => x.action);
    for (const a of ['compliance.requirement.updated', 'compliance.evidence.added', 'compliance.action.added', 'compliance.action.completed']) expect(h).toContain(a);
  });
});
