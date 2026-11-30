/**
 * G08: behaviour during a database outage, and recovery afterwards.
 *
 * A TCP relay sits between the API's connection pool and PostgreSQL. The test
 * cuts the relay (closing live connections and refusing new ones), checks that
 * the API fails CLOSED (503, never 2xx or an unprotected bypass), that /health
 * stays up while /ready reports not_ready, and that service resumes without a
 * restart once the database is reachable again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import net from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';

const enabled = Boolean(process.env.DATABASE_URL);

class Relay {
  server?: net.Server; sockets = new Set<net.Socket>(); port = 0;
  constructor(private target: { host: string; port: number }) {}
  async start(port = 0) {
    this.server = net.createServer(client => {
      const upstream = net.connect(this.target.port, this.target.host);
      for (const s of [client, upstream]) { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); s.on('error', () => {}); }
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>(r => this.server!.listen(port, '127.0.0.1', () => r()));
    this.port = (this.server!.address() as net.AddressInfo).port;
  }
  /** Simulates the database becoming unreachable: drop every connection and stop listening. */
  async cut() {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>(r => this.server!.close(() => r()));
  }
  async restore() { await this.start(this.port); }
}

describe.skipIf(!enabled)('G08 database outage: fail closed, then recover', () => {
  const dbUrl = new URL(process.env.DATABASE_URL || 'postgresql://x@127.0.0.1:5432/x');
  const relay = new Relay({ host: dbUrl.hostname, port: Number(dbUrl.port || 5432) });
  let pool: pg.Pool; let app: any;

  beforeAll(async () => {
    await relay.start();
    const viaRelay = new URL(dbUrl.toString()); viaRelay.hostname = '127.0.0.1'; viaRelay.port = String(relay.port);
    pool = new pg.Pool({ connectionString: viaRelay.toString(), max: 4, connectionTimeoutMillis: 1500, idleTimeoutMillis: 1000 });
    pool.on('error', () => {}); // idle clients dropped by the outage must not crash the process
    app = createApp(pool);
  });
  afterAll(async () => { await pool?.end().catch(() => {}); await relay.cut().catch(() => {}); });

  const csrf = async () => {
    const r = await request(app).get('/api/v1/auth/csrf');
    return { token: r.headers['x-csrf-token'], cookie: r.headers['set-cookie'][0].split(';')[0] };
  };

  it('works normally before the outage', async () => {
    expect((await request(app).get('/ready')).body.databaseConnected).toBe(true);
    expect((await request(app).get('/api/v1/organisations')).status).toBe(401);
  });

  it('a valid session gets 503 (retry), not 401 (signed out), if the database drops after the rate check', async () => {
    // Register and verify a user while the database is up.
    const { token, cookie } = await csrf();
    const email = `outage-${Date.now()}@example.test`;
    const reg = await request(app).post('/api/v1/auth/register').set('Cookie', cookie).set('X-CSRF-Token', token)
      .send({ email, password: 'outage-test-password-1', fullName: 'Outage Tester', organisationName: 'Outage Org' });
    expect(reg.status).toBe(201);
    const access = reg.headers['set-cookie'].find((c: string) => c.startsWith('ucp_access=')).split(';')[0];
    // Call the auth middleware directly against a dead pool (rate check already passed).
    const { authMiddleware } = await import('../src/auth.js');
    const dead = new pg.Pool({ connectionString: 'postgresql://x:y@127.0.0.1:1/none', connectionTimeoutMillis: 500 });
    dead.on('error', () => {});
    const out: any = {};
    const res: any = { status(c: number) { out.status = c; return this; }, json(b: any) { out.body = b; return this; } };
    await authMiddleware(dead as any)({ headers: { cookie: access }, method: 'GET', originalUrl: '/api/v1/wallet' } as any, res, () => { out.next = true; });
    await dead.end().catch(() => {});
    expect(out.status).toBe(503);
    expect(out.body.error).toBe('session_check_unavailable');
  });

  it('fails closed with 503 while the database is unreachable, and keeps /health up', async () => {
    await relay.cut();
    const started = Date.now();
    const api = await request(app).get('/api/v1/organisations');
    expect(api.status).toBe(503);
    expect(api.body.error).toBe('rate_limit_unavailable');
    const { token, cookie } = await csrf();
    const login = await request(app).post('/api/v1/auth/login').set('Cookie', cookie).set('X-CSRF-Token', token)
      .send({ email: 'someone@example.test', password: 'whatever-password-1' });
    expect(login.status).toBe(503); // never a bypass of the brute-force guard
    const forgot = await request(app).post('/api/v1/auth/password/forgot').set('Cookie', cookie).set('X-CSRF-Token', token).send({ email: 'someone@example.test' });
    expect(forgot.status).toBeGreaterThanOrEqual(500);
    expect(forgot.body.message).not.toMatch(/ECONNREFUSED|password|postgres/i); // no internal detail leaked
    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(503); expect(ready.body.databaseConnected).toBe(false);
    expect((await request(app).get('/health')).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(15_000); // bounded by connection timeouts, not hanging
  });

  it('recovers automatically once the database is reachable again (no restart)', async () => {
    await relay.restore();
    let ready = await request(app).get('/ready');
    for (let i = 0; i < 10 && ready.status !== 200; i++) { await new Promise(r => setTimeout(r, 300)); ready = await request(app).get('/ready'); }
    expect(ready.status).toBe(200);
    expect((await request(app).get('/api/v1/organisations')).status).toBe(401);
  });
});
