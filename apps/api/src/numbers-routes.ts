import crypto from 'node:crypto';
import type express from 'express';
import type { Pool } from 'pg';
import { requirePermission, writeAudit } from './auth.js';
import { runWithTenantContext } from './tenant-context.js';
import { normalisePhone } from './messaging.js';
import { CALL_ACTIONS, addMonth, chargeWallet, releaseRental, routeCall, validHours } from './numbers.js';

type Handler = (req: express.Request, res: express.Response) => Promise<any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = ['geographic', 'toll_free', 'mobile', 'national'];
const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const price = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) && n >= 0 && n <= 100000 && Math.round(n * 100) === n * 100 ? n : NaN; };
/** Ghana numbers: 0302123456 / 0800123456 / 0244123456 → +233…; other countries in +E.164. */
const toE164 = (raw: unknown) => { const s = String(raw ?? '').replace(/[\s\-().]/g, ''); if (/^0\d{9}$/.test(s)) return '+233' + s.slice(1); if (/^233\d{9}$/.test(s)) return '+' + s; return /^\+[1-9]\d{7,14}$/.test(s) ? s : null; };

function webhookAuthorised(req: express.Request, res: express.Response) {
  const secret = process.env.PROVIDER_WEBHOOK_SECRET || '';
  if (secret.length < 24) { res.status(503).json({ error: 'webhook_not_configured' }); return false; }
  if (!crypto.timingSafeEqual(Buffer.from(sha(req.get('x-webhook-secret') || '')), Buffer.from(sha(secret)))) { res.status(401).json({ error: 'invalid_webhook_secret' }); return false; }
  return true;
}

export function mountNumbers(app: express.Express, db: Pool, authenticate: express.RequestHandler, asyncRoute: (fn: Handler) => express.RequestHandler) {
  const tenantOf = (req: express.Request, res: express.Response) => {
    const t = req.auth?.tenantId; if (!t) { res.status(409).json({ error: 'organisation_required', message: 'Select an organisation first.' }); return null; } return t;
  };
  const ownerOnly: express.RequestHandler = (req, res, next) => { if (!req.auth?.isPlatformOwner) { res.status(403).json({ error: 'forbidden', message: 'Platform Owner access is required.' }); return; } next(); };
  const voiceProviderId = async (code: string) => (await db.query('SELECT id FROM voice_providers WHERE code=$1', [code])).rows[0]?.id || null;

  /* =============================== Platform Owner: number pool =============================== */
  app.get('/api/v1/admin/numbers', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    const status = typeof req.query.status === 'string' && ['available', 'assigned', 'quarantine', 'retired'].includes(req.query.status) ? req.query.status : null;
    const rows = (await db.query(`SELECT i.*, t.display_name AS organisation, n.status AS rental_status, n.next_renewal_at
      FROM number_inventory i LEFT JOIN tenant_numbers n ON n.number_id=i.id AND n.status IN ('active','suspended') LEFT JOIN tenants t ON t.id=n.tenant_id
      WHERE ($1::text IS NULL OR i.status=$1) ORDER BY i.e164 LIMIT 1000`, [status])).rows;
    const summary = (await db.query(`SELECT status, count(*)::int n FROM number_inventory GROUP BY status`)).rows;
    res.json({ numbers: rows, summary: Object.fromEntries(summary.map(r => [r.status, r.n])) });
  }));
  app.post('/api/v1/admin/numbers', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    const b = req.body || {};
    const list: unknown[] = Array.isArray(b.numbers) ? b.numbers : String(b.numbers || '').split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    const caps = Array.isArray(b.capabilities) ? Array.from(new Set(b.capabilities)) : [];
    const monthly = price(b.monthlyPrice), setup = price(b.setupPrice);
    if (!list.length || list.length > 1000) return res.status(400).json({ error: 'validation_error', message: 'Give between 1 and 1000 numbers.' });
    if (!TYPES.includes(b.numberType)) return res.status(400).json({ error: 'validation_error', message: 'Choose the number type.' });
    if (!caps.length || !caps.every(c => c === 'voice' || c === 'sms')) return res.status(400).json({ error: 'validation_error', message: 'Choose voice, SMS or both.' });
    if (Number.isNaN(monthly) || Number.isNaN(setup)) return res.status(400).json({ error: 'validation_error', message: 'Prices must be amounts in GHS (two decimals at most).' });
    if (!b.isTest && (typeof b.source !== 'string' || b.source.trim().length < 3)) return res.status(400).json({ error: 'validation_error', message: 'Record where these numbers come from (carrier or NCA allocation reference).' });
    let added = 0, duplicates = 0; const invalid: string[] = [];
    for (const raw of list) {
      const e = toE164(raw); if (!e) { invalid.push(String(raw).slice(0, 30)); continue; }
      const r = await db.query(`INSERT INTO number_inventory(e164,number_type,region,capabilities,source,monthly_price,setup_price,is_test,added_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (e164) DO NOTHING`,
        [e, b.numberType, typeof b.region === 'string' ? b.region.slice(0, 60) || null : null, caps, typeof b.source === 'string' ? b.source.slice(0, 120) : null, monthly, setup, Boolean(b.isTest), req.auth!.userId]);
      if (r.rowCount) added++; else duplicates++;
    }
    await writeAudit(db, req.auth!.userId, null, 'numbers.inventory.add', 'number_inventory', null, req);
    res.status(201).json({ added, duplicates, invalid });
  }));
  app.patch('/api/v1/admin/numbers/:id', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const cur = (await db.query('SELECT * FROM number_inventory WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not_found' });
    const status = req.body?.status ?? cur.status;
    if (status !== cur.status && !(['available', 'retired'].includes(status) && ['available', 'retired', 'quarantine'].includes(cur.status))) return res.status(409).json({ error: 'invalid_status', message: 'Rented numbers must be released by the customer (or after non-payment) first.' });
    const monthly = req.body?.monthlyPrice === undefined ? Number(cur.monthly_price) : price(req.body.monthlyPrice);
    const setup = req.body?.setupPrice === undefined ? Number(cur.setup_price) : price(req.body.setupPrice);
    if (Number.isNaN(monthly) || Number.isNaN(setup)) return res.status(400).json({ error: 'validation_error' });
    const r = (await db.query(`UPDATE number_inventory SET status=$2, quarantine_until=CASE WHEN $2='quarantine' THEN quarantine_until END, monthly_price=$3, setup_price=$4, updated_at=now() WHERE id=$1 RETURNING *`, [cur.id, status, monthly, setup])).rows[0];
    await writeAudit(db, req.auth!.userId, null, 'numbers.inventory.update', 'number_inventory', cur.id, req);
    res.json({ number: r, note: 'Price changes apply to new rentals; existing rentals keep their price.' });
  }));

  /* =============================== Customers: find and rent =============================== */
  app.get('/api/v1/numbers/available', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const type = typeof req.query.type === 'string' && TYPES.includes(req.query.type) ? req.query.type : null;
    const cap = req.query.capability === 'sms' || req.query.capability === 'voice' ? req.query.capability : null;
    const region = typeof req.query.region === 'string' && req.query.region.trim() ? req.query.region.trim().slice(0, 60) : null;
    const contains = typeof req.query.contains === 'string' ? req.query.contains.replace(/\D/g, '').slice(0, 10) : '';
    const rows = (await db.query(`SELECT id, e164, number_type, region, capabilities, monthly_price, setup_price, is_test FROM number_inventory
      WHERE status='available' AND ($1::text IS NULL OR number_type=$1) AND ($2::text IS NULL OR $2 = ANY(capabilities)) AND ($3::text IS NULL OR region ILIKE $3) AND ($4 = '' OR e164 LIKE '%'||$4||'%')
      ORDER BY is_test, e164 LIMIT 50`, [type, cap, region, contains])).rows;
    const regions = (await db.query(`SELECT DISTINCT region FROM number_inventory WHERE status='available' AND region IS NOT NULL ORDER BY region`)).rows.map(r => r.region);
    res.json({ numbers: rows, regions });
  }));

  app.post('/api/v1/numbers', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const b = req.body || {};
    if (!UUID.test(String(b.numberId))) return res.status(400).json({ error: 'validation_error', message: 'Choose a number.' });
    if (typeof b.purpose !== 'string' || b.purpose.trim().length < 5) return res.status(400).json({ error: 'validation_error', message: 'Say what the number will be used for (at least 5 characters).' });
    if (b.declaration !== true) return res.status(400).json({ error: 'declaration_required', message: 'Confirm the number will be used lawfully and by your organisation.' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const n = (await client.query(`SELECT * FROM number_inventory WHERE id=$1 FOR UPDATE`, [b.numberId])).rows[0];
      if (!n || n.status !== 'available') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'number_unavailable', message: 'That number has just been taken. Choose another.' }); }
      const due = Number(n.setup_price) + Number(n.monthly_price);
      const charge = await chargeWallet(client, { tenantId: t, amount: due, unit: 'setup_and_first_month', description: `Number ${n.e164}: setup and first month`, reference: `number-start:${n.id}:${Date.now()}`, userId: req.auth!.userId });
      if (!charge.ok) { await client.query('ROLLBACK'); return res.status(402).json({ error: 'insufficient_wallet_balance', message: `This number costs GHS ${due.toFixed(2)} now (setup + first month). Your wallet has GHS ${charge.balance.toFixed(2)}.`, required: due, balance: charge.balance }); }
      let inboundId: string | null = null;
      if (n.capabilities.includes('sms')) inboundId = (await client.query(`INSERT INTO inbound_numbers(tenant_id,number,is_shared,label,created_by) VALUES($1,$2,false,$3,$4) RETURNING id`, [t, n.e164, 'Virtual number', req.auth!.userId])).rows[0].id;
      const sub = (await client.query(`INSERT INTO tenant_numbers(tenant_id,number_id,e164,label,purpose,monthly_price,next_renewal_at,inbound_number_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [t, n.id, n.e164, typeof b.label === 'string' ? b.label.slice(0, 60) || null : null, b.purpose.trim().slice(0, 300), n.monthly_price, addMonth(new Date()), inboundId, req.auth!.userId])).rows[0];
      await client.query(`UPDATE number_inventory SET status='assigned', updated_at=now() WHERE id=$1`, [n.id]);
      await writeAudit(client, req.auth!.userId, t, 'numbers.rent', 'tenant_number', sub.id, req);
      await client.query('COMMIT');
      res.status(201).json({ number: sub, charged: due, note: n.is_test ? 'Test number: it is not connected to any network.' : 'Calls and texts reach this number once the carrier routes it to the platform.' });
    } catch (e: any) { await client.query('ROLLBACK'); if (e.code === '23505') return res.status(409).json({ error: 'number_unavailable', message: 'That number is already in use.' }); throw e; } finally { client.release(); }
  }));

  app.get('/api/v1/numbers', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const rows = (await db.query(`SELECT n.*, i.number_type, i.region, i.capabilities, i.is_test,
      (SELECT count(*)::int FROM voice_calls c WHERE c.tenant_id=n.tenant_id AND c.to_number=n.e164 AND c.created_at > now() - interval '30 days') AS calls_30d
      FROM tenant_numbers n JOIN number_inventory i ON i.id=n.number_id WHERE n.tenant_id=$1 AND n.status <> 'released' ORDER BY n.created_at`, [t])).rows;
    const flows = (await db.query(`SELECT id, name FROM ivr_flows WHERE tenant_id=$1 AND status='published' ORDER BY name`, [t])).rows;
    const queues = (await db.query(`SELECT id, name FROM cc_queues WHERE tenant_id=$1 ORDER BY name`, [t])).rows;
    res.json({ numbers: rows, ivrFlows: flows, queues });
  }));

  async function checkTarget(t: string, action: string, target: unknown): Promise<string | null | { error: string }> {
    if (action === 'forward') { const p = normalisePhone(target); return p ? p : { error: 'Enter the phone number calls should ring.' }; }
    if (action === 'ivr') return UUID.test(String(target)) && (await db.query(`SELECT 1 FROM ivr_flows WHERE id=$1 AND tenant_id=$2 AND status='published'`, [target, t])).rowCount ? String(target) : { error: 'Choose a published IVR flow.' };
    if (action === 'queue') return UUID.test(String(target)) && (await db.query(`SELECT 1 FROM cc_queues WHERE id=$1 AND tenant_id=$2`, [target, t])).rowCount ? String(target) : { error: 'Choose a contact-centre queue.' };
    return null;
  }
  app.patch('/api/v1/numbers/:id', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const cur = (await db.query(`SELECT * FROM tenant_numbers WHERE id=$1 AND tenant_id=$2 AND status <> 'released'`, [req.params.id, t])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not_found' });
    const b = req.body || {};
    const openAction = b.openAction ?? cur.open_action, afterAction = b.afterAction ?? cur.after_action;
    if (!CALL_ACTIONS.includes(openAction) || !CALL_ACTIONS.includes(afterAction)) return res.status(400).json({ error: 'validation_error', message: 'Unknown call action.' });
    const openTarget = await checkTarget(t, openAction, b.openTarget ?? cur.open_target); if (openTarget && typeof openTarget === 'object') return res.status(400).json({ error: 'validation_error', message: `Open hours: ${openTarget.error}` });
    const afterTarget = await checkTarget(t, afterAction, b.afterTarget ?? cur.after_target); if (afterTarget && typeof afterTarget === 'object') return res.status(400).json({ error: 'validation_error', message: `After hours: ${afterTarget.error}` });
    const hours = b.hours ?? cur.hours; if (!validHours(hours)) return res.status(400).json({ error: 'validation_error', message: 'Opening hours need days (Mon–Sun) and an opening time before the closing time.' });
    const greeting = typeof b.greeting === 'string' ? b.greeting.trim() : cur.greeting; if (!greeting || greeting.length > 500) return res.status(400).json({ error: 'validation_error', message: 'Greeting: 1–500 characters.' });
    const r = (await db.query(`UPDATE tenant_numbers SET label=$3, open_action=$4, open_target=$5, after_action=$6, after_target=$7, hours=$8, greeting=$9, record_calls=$10, updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING *`,
      [cur.id, t, typeof b.label === 'string' ? b.label.slice(0, 60) || null : cur.label, openAction, openTarget, afterAction, afterTarget, hours, greeting, typeof b.recordCalls === 'boolean' ? b.recordCalls : cur.record_calls])).rows[0];
    await writeAudit(db, req.auth!.userId, t, 'numbers.configure', 'tenant_number', cur.id, req);
    res.json({ number: r });
  }));

  app.post('/api/v1/numbers/:id/release', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const s = (await client.query(`SELECT * FROM tenant_numbers WHERE id=$1 AND tenant_id=$2 AND status IN ('active','suspended') FOR UPDATE`, [req.params.id, t])).rows[0];
      if (!s) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'not_found' }); }
      if (req.body?.confirm !== s.e164) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'confirmation_required', message: `Type ${s.e164} to confirm.` }); }
      await releaseRental(client, s);
      await writeAudit(client, req.auth!.userId, t, 'numbers.release', 'tenant_number', s.id, req);
      await client.query('COMMIT');
      res.json({ released: true, message: `${s.e164} released. It stays reserved for 30 days in case you change your mind (ask support), then returns to the pool.` });
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }));

  /** Shows exactly what would happen to a call right now (or at a chosen time) and logs it as a test. */
  app.post('/api/v1/numbers/:id/test-call', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const s = (await db.query(`SELECT * FROM tenant_numbers WHERE id=$1 AND tenant_id=$2 AND status <> 'released'`, [req.params.id, t])).rows[0];
    if (!s) return res.status(404).json({ error: 'not_found' });
    const from = normalisePhone(req.body?.from || '0244123456'); const at = req.body?.at ? new Date(req.body.at) : new Date();
    if (!from || Number.isNaN(at.getTime())) return res.status(400).json({ error: 'validation_error' });
    const decision = s.status === 'active' ? routeCall(s, at) : { action: 'announcement' as const, say: 'This number is temporarily unavailable.', record: false, open: false };
    const call = (await db.query(`INSERT INTO voice_calls(tenant_id,provider_id,direction,from_number,to_number,status,started_at,ended_at,metadata,created_by) VALUES($1,$2,'inbound',$3,$4,'completed',$5,$5,$6,$7) RETURNING id`,
      [t, await voiceProviderId('mock'), from, s.e164, at, { simulated: true, decision, numberId: s.id }, req.auth!.userId])).rows[0];
    res.json({ decision, callId: call.id, at: at.toISOString() });
  }));

  app.get('/api/v1/numbers/:id/calls', authenticate, requirePermission('numbers:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const s = (await db.query('SELECT e164 FROM tenant_numbers WHERE id=$1 AND tenant_id=$2', [req.params.id, t])).rows[0];
    if (!s) return res.status(404).json({ error: 'not_found' });
    res.json({ calls: (await db.query(`SELECT id, from_number, status, duration_seconds, started_at, created_at, metadata FROM voice_calls WHERE tenant_id=$1 AND to_number=$2 ORDER BY created_at DESC LIMIT 100`, [t, s.e164])).rows });
  }));

  /* =============================== Carrier callbacks =============================== */
  app.post('/api/v1/webhooks/voice-inbound/:providerCode', asyncRoute(async (req, res) => {
    if (!webhookAuthorised(req, res)) return;
    const b = req.body || {}; const to = toE164(b.to); const from = normalisePhone(b.from) || String(b.from || '').slice(0, 20); const callId = String(b.callId || '');
    if (!to || !/^[\w.:-]{4,120}$/.test(callId)) return res.status(400).json({ error: 'invalid_call' });
    const route = (await db.query('SELECT * FROM virtual_number_route($1)', [to])).rows[0];
    if (!route) return res.json({ action: 'announcement', say: 'The number you have called is not in service.', record: false });
    const out = await runWithTenantContext({ tenantId: route.tenant_id, isPlatformOwner: false }, async () => {
      const s = (await db.query('SELECT * FROM tenant_numbers WHERE id=$1', [route.subscription_id])).rows[0];
      const d = routeCall(s, new Date());
      await db.query(`INSERT INTO voice_calls(tenant_id,provider_id,direction,from_number,to_number,status,provider_call_id,started_at,metadata) VALUES($1,$2,'inbound',$3,$4,'routing',$5,now(),$6)`,
        [route.tenant_id, await voiceProviderId(req.params.providerCode), from || 'unknown', to, callId, { decision: d, numberId: s.id }]);
      return d;
    });
    const { open: _open, ...instruction } = out;
    res.json(instruction);
  }));
  app.post('/api/v1/webhooks/voice-status/:providerCode', asyncRoute(async (req, res) => {
    if (!webhookAuthorised(req, res)) return;
    const b = req.body || {}; const callId = String(b.callId || '');
    const statuses = ['ringing', 'answered', 'completed', 'failed', 'busy', 'no_answer', 'cancelled'];
    if (!/^[\w.:-]{4,120}$/.test(callId) || !statuses.includes(b.status)) return res.status(400).json({ error: 'invalid_status' });
    const c = (await db.query('SELECT * FROM voice_call_for_provider_id($1)', [callId])).rows[0];
    if (!c) return res.status(404).json({ error: 'unknown_call' });
    const dur = Number.isInteger(b.durationSeconds) && b.durationSeconds >= 0 && b.durationSeconds < 86400 ? b.durationSeconds : null;
    await runWithTenantContext({ tenantId: c.tenant_id, isPlatformOwner: false }, () => db.query(`UPDATE voice_calls SET status=$2, duration_seconds=COALESCE($3,duration_seconds),
      answered_at=CASE WHEN $2='answered' THEN now() ELSE answered_at END, ended_at=CASE WHEN $2 IN ('completed','failed','busy','no_answer','cancelled') THEN now() ELSE ended_at END,
      metadata=metadata || $4::jsonb, updated_at=now() WHERE id=$1`, [c.call_id, b.status, dur, JSON.stringify(typeof b.recordingUrl === 'string' && /^https:\/\//.test(b.recordingUrl) ? { recordingUrl: b.recordingUrl.slice(0, 500) } : {})]));
    res.json({ received: true });
  }));
}
