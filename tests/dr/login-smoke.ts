// Application-level restore check: log in a pre-backup user against the restored DB.
// usage: DATABASE_URL=<restored db as ucp_api> SMOKE_EMAIL=.. SMOKE_PASSWORD=.. npx tsx tests/dr/login-smoke.ts
import { createApp } from '../../apps/api/src/app.ts';
const app = createApp();
const srv = app.listen(0, async () => {
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const c = await fetch(`${base}/api/v1/auth/csrf`); const csrf = c.headers.get('x-csrf-token')!;
  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, cookie: `ucp_csrf=${csrf}` },
    body: JSON.stringify({ email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD }) });
  const cookies = login.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  const wallet = await fetch(`${base}/api/v1/wallet`, { headers: { cookie: cookies } });
  console.log(`login=${login.status} wallet=${wallet.status}`);
  process.exit(login.status === 200 && wallet.status === 200 ? 0 : 1);
});
