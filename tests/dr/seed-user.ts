// Seed a known, email-verified user via the real API (so the drill restores data written by the application).
import pg from 'pg';
import { createApp } from '../../apps/api/src/app.ts';
const app = createApp();
const srv = app.listen(0, async () => {
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const c = await fetch(`${base}/api/v1/auth/csrf`); const csrf = c.headers.get('x-csrf-token')!;
  const headers = { 'content-type': 'application/json', 'x-csrf-token': csrf, cookie: `ucp_csrf=${csrf}` };
  const r = await fetch(`${base}/api/v1/auth/register`, { method: 'POST', headers,
    body: JSON.stringify({ email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD, fullName: 'DR Drill User', organisationName: 'DR Drill Org' }) });
  console.log(`register=${r.status}`);
  // Verify the address with the emailed link from the local outbox (EMAIL_TRANSPORT=outbox).
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const body = (await pool.query(`SELECT body_text FROM email_outbox WHERE lower(to_address)=lower($1) ORDER BY created_at DESC LIMIT 1`, [process.env.SMOKE_EMAIL])).rows[0]?.body_text || '';
  await pool.end();
  const token = /verify_email=([A-Za-z0-9_-]+)/.exec(body)?.[1];
  const v = await fetch(`${base}/api/v1/auth/email/verify`, { method: 'POST', headers, body: JSON.stringify({ token }) });
  console.log(`verify=${v.status}`);
  process.exit(r.status === 201 && v.status === 200 ? 0 : 1);
});
