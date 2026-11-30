/**
 * G14 load test (local, single host). Start the API first, with a raised per-IP limit:
 *   API_RATE_LIMIT_PER_MINUTE=1000000 npm run start --workspace @ucp/api   (after npm run build)
 * then:  node tests/load/run-load.mjs [baseUrl] [seconds] [connections]
 * Needs DATABASE_URL (ucp_api) to read the verification link from the local email outbox.
 * Pass criteria: no transport errors, no 5xx, every response the expected status, p99 < 1000 ms.
 */
import autocannon from 'autocannon';
import pg from 'pg';

const base = process.argv[2] || 'http://127.0.0.1:4100';
const duration = Number(process.argv[3] || 15);
const connections = Number(process.argv[4] || 50);
const origin = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0];

async function session() {
  const c = await fetch(`${base}/api/v1/auth/csrf`); const csrf = c.headers.get('x-csrf-token');
  const h = { 'content-type': 'application/json', 'x-csrf-token': csrf, cookie: `ucp_csrf=${csrf}`, origin };
  const email = `load-${Date.now()}@example.test`;
  const reg = await fetch(`${base}/api/v1/auth/register`, { method: 'POST', headers: h,
    body: JSON.stringify({ email, password: 'load-test-password-1', fullName: 'Load Tester', organisationName: 'Load Org' }) });
  if (reg.status !== 201) throw new Error(`register ${reg.status}`);
  const cookies = reg.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const body = (await pool.query(`SELECT body_text FROM email_outbox WHERE to_address=$1 ORDER BY created_at DESC LIMIT 1`, [email])).rows[0].body_text;
  await pool.end();
  const token = /verify_email=([A-Za-z0-9_-]+)/.exec(body)[1];
  const rotated = reg.headers.get('x-csrf-token'); // registration issues a fresh CSRF token with the session
  const v = await fetch(`${base}/api/v1/auth/email/verify`, { method: 'POST', headers: { ...h, 'x-csrf-token': rotated, cookie: cookies }, body: JSON.stringify({ token }) });
  if (v.status !== 200) throw new Error(`verify ${v.status}`);
  return cookies;
}

function run(title, path, headers, expected) {
  return new Promise((resolve, reject) => {
    autocannon({ url: base + path, duration, connections, headers }, (err, r) => {
      if (err) return reject(err);
      const unexpected = r.non2xx && expected === 200 ? r.non2xx : 0;
      const row = {
        scenario: title, path, connections, seconds: duration,
        requests: r.requests.total, reqPerSec: Math.round(r.requests.average),
        p50ms: r.latency.p50, p97_5ms: r.latency.p97_5, p99ms: r.latency.p99, maxMs: r.latency.max,
        errors: r.errors, timeouts: r.timeouts, non2xx: r.non2xx, '5xx': r['5xx'],
      };
      row.pass = row.errors === 0 && row.timeouts === 0 && row['5xx'] === 0 && unexpected === 0 && row.p99ms < 1000;
      resolve(row);
    });
  });
}

const cookies = await session();
const results = [];
results.push(await run('Health (no database)', '/health', {}, 200));
results.push(await run('Session check: rate limiter + session query', '/api/v1/auth/me', { cookie: cookies }, 200));
results.push(await run('Wallet: limiter + session + RLS transaction', '/api/v1/wallet', { cookie: cookies }, 200));
console.table(results.map(({ path, ...r }) => r));
console.log(JSON.stringify({ generatedAt: new Date().toISOString(), base, results }, null, 2));
process.exit(results.every(r => r.pass) ? 0 : 1);
