import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

const enabled = Boolean(process.env.DATABASE_URL);
const TOKEN = 'metrics-test-token-0123456789abcdef';

describe.skipIf(!enabled)('G11 metrics endpoint', () => {
  const saved = process.env.METRICS_TOKEN;
  const app = enabled ? createApp() : (undefined as any);
  beforeAll(() => { process.env.METRICS_TOKEN = TOKEN; });
  afterAll(() => { if (saved === undefined) delete process.env.METRICS_TOKEN; else process.env.METRICS_TOKEN = saved; });

  it('is disabled (404) when no token is configured, and requires the bearer token otherwise', async () => {
    delete process.env.METRICS_TOKEN;
    expect((await request(app).get('/metrics')).status).toBe(404);
    process.env.METRICS_TOKEN = 'too-short';
    expect((await request(app).get('/metrics')).status).toBe(404);
    process.env.METRICS_TOKEN = TOKEN;
    expect((await request(app).get('/metrics')).status).toBe(401);
    expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong-token-0123456789abcdef')).status).toBe(401);
    expect((await request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`)).status).toBe(200);
  });

  it('exposes valid Prometheus text with route templates, never raw ids, emails or tokens', async () => {
    const secretish = 'someone.private@example.test';
    await request(app).get('/api/v1/organisations/11111111-2222-3333-4444-555555555555/switch');
    await request(app).get(`/api/v1/auth/me?email=${encodeURIComponent(secretish)}`);
    await request(app).get('/api/v1/organisations');
    const r = await request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`);
    expect(r.headers['content-type']).toMatch(/text\/plain/);
    const text: string = r.text;
    // Every non-comment line is `name{labels} value` or `name value`.
    for (const line of text.split('\n').filter(l => l && !l.startsWith('#')))
      expect(line).toMatch(/^[a-zA-Z_:][a-zA-Z0-9_:]*(\{([a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\]|\\.)*",?)*\})? -?[0-9.e+-]+$/);
    expect(text).toMatch(/ucp_db_up 1/);
    expect(text).toMatch(/ucp_http_requests_total\{method="GET",route="\/api\/v1\/organisations",status="401"\} \d+/);
    expect(text).toMatch(/ucp_http_request_duration_seconds_bucket\{.*le="\+Inf"\} \d+/);
    expect(text).toMatch(/ucp_api_errors_total\{code="unauthorized",status="401"\} \d+/);
    expect(text).not.toContain('11111111-2222');
    expect(text).not.toContain(secretish);
    expect(text).not.toContain(TOKEN);
  });
});
