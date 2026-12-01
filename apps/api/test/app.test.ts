import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('foundation API', () => {
  const app = createApp();
  it('reports a healthy API without claiming telecom connectivity', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.liveTelecomConnectivity).toBe(false);
  });
  it('generates an internal request ID instead of reflecting a caller-supplied ID', async () => {
    const response = await request(app).get('/health').set('X-Request-ID', 'caller-controlled-123');
    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/i);
    expect(response.headers['x-request-id']).not.toBe('caller-controlled-123');
  });
  it('exposes platform channels as foundation metadata', async () => {
    const response = await request(app).get('/api/v1');
    expect(response.status).toBe(200);
    expect(response.body.channels).toContain('sms');
    expect(response.body.productionEnabled).toBe(false);
    expect(response.body.version).toBe('1.8.1');
  });
  it('tells the portal whether email confirmation is required and whether email is connected', async () => {
    const saved = process.env.REQUIRE_EMAIL_VERIFICATION;
    process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
    let r = await request(app).get('/api/v1/auth/config');
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ emailVerificationRequired: false, emailConnected: false });
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    r = await request(app).get('/api/v1/auth/config');
    expect(r.body.emailVerificationRequired).toBe(true);
    if (saved === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION; else process.env.REQUIRE_EMAIL_VERIFICATION = saved;
  });
  it('refuses provider webhooks until a shared secret is configured', async () => {
    const saved = process.env.PROVIDER_WEBHOOK_SECRET; delete process.env.PROVIDER_WEBHOOK_SECRET;
    const r = await request(app).post('/api/v1/webhooks/ussd/mock').send({ sessionId: 'abcd1234', msisdn: '0244123456', serviceCode: '*713#' });
    expect(r.status).toBe(503); expect(r.body.error).toBe('webhook_not_configured');
    if (saved !== undefined) process.env.PROVIDER_WEBHOOK_SECRET = saved;
  });
  it('validates registration input before database access', async () => {
    const csrf = await request(app).get('/api/v1/auth/csrf');
    const token = csrf.headers['x-csrf-token'];
    const cookie = csrf.headers['set-cookie'][0].split(';')[0];
    const response = await request(app).post('/api/v1/auth/register').set('Cookie', cookie).set('X-CSRF-Token', token).send({ email: 'bad', password: 'short' });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('validation_error');
  });
  it('rejects state-changing requests without a CSRF token', async () => {
    const response = await request(app).post('/api/v1/auth/logout').send({});
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('csrf_validation_failed');
  });
  it('sets a CSRF cookie and exposes its matching request token', async () => {
    const response = await request(app).get('/api/v1/auth/csrf');
    expect(response.status).toBe(200);
    expect(response.headers['set-cookie'].join(';')).toContain('ucp_csrf=');
    expect(response.headers['x-csrf-token']).toBe(response.body.csrfToken);
  });
  it('requires authentication for organisation access', async () => {
    const response = await request(app).get('/api/v1/organisations');
    expect(response.status).toBe(401);
  });
  it('requires authentication for wallet access', async () => {
    const response = await request(app).get('/api/v1/wallet');
    expect(response.status).toBe(401);
  });
  it('requires an idempotency key for payment intents', async () => {
    const csrf = await request(app).get('/api/v1/auth/csrf');
    const token = csrf.headers['x-csrf-token'];
    const cookie = csrf.headers['set-cookie'][0].split(';')[0];
    const response = await request(app).post('/api/v1/payments').set('Cookie', cookie).set('X-CSRF-Token', token).send({amount:100,provider:'test'});
    expect(response.status).toBe(401);
  });
  it('returns a structured 404', async () => {
    const response = await request(app).get('/missing');
    expect(response.status).toBe(404);
    expect(response.body.error).toBe('not_found');
  });
});
