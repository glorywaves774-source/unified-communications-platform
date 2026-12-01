import crypto from 'node:crypto';
import type express from 'express';
import type { Pool } from 'pg';
import { requirePermission, writeAudit } from './auth.js';
import { runWithTenantContext } from './tenant-context.js';
import { appBaseUrl } from './email.js';
import { normalisePhone, maskPhone } from './messaging.js';
import { paystackOutcome, paystackSignatureValid } from './paystack.js';
import {
  NETWORKS, NETWORK_NAMES, START_WORDS, STARTER_USSD, STOP_WORDS, collectProvider, completeCollection, detectNetwork, firstWord, money,
  personalise, publicCode, secondWord, startCollection, ussdStep, validateUssd, type UssdDefinition, type UssdState,
} from './engagement.js';

type Handler = (req: express.Request, res: express.Response) => Promise<any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAY_CODE = /^[A-Za-z0-9]{10,16}$/;
const asTenant = <T>(tenantId: string, fn: () => Promise<T>) => runWithTenantContext({ tenantId, isPlatformOwner: false }, fn);
const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/** Provider callbacks must carry the shared secret configured in PROVIDER_WEBHOOK_SECRET. */
function webhookAuthorised(req: express.Request, res: express.Response) {
  const secret = process.env.PROVIDER_WEBHOOK_SECRET || '';
  if (secret.length < 24) { res.status(503).json({ error: 'webhook_not_configured', message: 'Set PROVIDER_WEBHOOK_SECRET (24+ characters) before connecting a provider.' }); return false; }
  const got = Buffer.from(sha(req.get('x-webhook-secret') || '')); const want = Buffer.from(sha(secret));
  if (!crypto.timingSafeEqual(got, want)) { res.status(401).json({ error: 'invalid_webhook_secret' }); return false; }
  return true;
}

export function mountEngagement(app: express.Express, db: Pool, authenticate: express.RequestHandler, asyncRoute: (fn: Handler) => express.RequestHandler) {
  const tenantOf = (req: express.Request, res: express.Response) => {
    const t = req.auth?.tenantId; if (!t) { res.status(409).json({ error: 'organisation_required', message: 'Select an organisation first.' }); return null; } return t;
  };
  async function bucket(scope: string, identity: string, windowMs: number) {
    const ws = Math.floor(Date.now() / windowMs) * windowMs;
    const r = await db.query(`INSERT INTO rate_limit_buckets(bucket_key,window_started_at,request_count,expires_at) VALUES($1,to_timestamp($2/1000.0),1,to_timestamp(($2+$3)/1000.0))
      ON CONFLICT(bucket_key) DO UPDATE SET request_count=rate_limit_buckets.request_count+1 RETURNING request_count`, [`${scope}:${sha(identity)}:${ws}`, ws, windowMs]);
    return Number(r.rows[0].request_count);
  }
  const smsProviderId = async () => (await db.query(`SELECT id FROM sms_providers WHERE code=$1`, [process.env.SMS_DEFAULT_PROVIDER || 'mock'])).rows[0]?.id as string | undefined;

  /* =============================== Two-way SMS =============================== */
  /** Routes and handles one inbound SMS. Returns null when no organisation owns the number/keyword. */
  async function handleInbound(msg: { from: string; to: string; body: string; providerMessageId?: string | null; simulated?: boolean }, onlyTenant?: string) {
    const from = normalisePhone(msg.from) || msg.from; const to = String(msg.to).replace(/\s/g, '');
    const w1 = firstWord(msg.body); const w2 = secondWord(msg.body);
    const isStop = STOP_WORDS.includes(w1), isStart = START_WORDS.includes(w1);
    const routes = (await db.query('SELECT * FROM route_inbound_sms($1,$2)', [to, isStop || isStart ? w2 : w1])).rows;
    let route = routes.find(r => r.keyword_id) || routes.find(r => r.dedicated);
    if (!route && (isStop || isStart)) route = (await db.query('SELECT * FROM route_inbound_sms($1,$2)', [to, ''])).rows.find(r => r.dedicated);
    if (!route || (onlyTenant && route.tenant_id !== onlyTenant)) return null;
    return asTenant(route.tenant_id, async () => {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const kw = route.keyword_id ? (await client.query('SELECT * FROM sms_keywords WHERE id=$1', [route.keyword_id])).rows[0] : null;
        let contact = (await client.query('SELECT * FROM contacts WHERE tenant_id=$1 AND phone_number=$2', [route.tenant_id, from])).rows[0];
        let action = 'inbox_only'; let replyText: string | null = null; let replySender: string | null = null;
        if (isStop) {
          action = 'opted_out';
          if (contact) contact = (await client.query(`UPDATE contacts SET consent_status='opted_out', opted_out_at=now(), consent_source='sms_stop', updated_at=now() WHERE id=$1 RETURNING *`, [contact.id])).rows[0];
        } else if (isStart) {
          action = 'opted_in';
          contact = contact
            ? (await client.query(`UPDATE contacts SET consent_status='opted_in', consented_at=now(), opted_out_at=NULL, consent_source='sms_start', updated_at=now() WHERE id=$1 RETURNING *`, [contact.id])).rows[0]
            : (await client.query(`INSERT INTO contacts(tenant_id,phone_number,consent_status,consent_source,consented_at) VALUES($1,$2,'opted_in','sms_start',now()) RETURNING *`, [route.tenant_id, from])).rows[0];
        } else if (kw) {
          action = kw.action;
          if (kw.action === 'join_group') {
            // Texting a join keyword is an explicit opt-in to that list (unless the person previously sent STOP).
            if (!contact) contact = (await client.query(`INSERT INTO contacts(tenant_id,phone_number,consent_status,consent_source,consented_at) VALUES($1,$2,'opted_in',$3,now()) RETURNING *`, [route.tenant_id, from, `sms_keyword:${kw.keyword}`])).rows[0];
            else if (contact.consent_status === 'unknown') contact = (await client.query(`UPDATE contacts SET consent_status='opted_in', consented_at=now(), consent_source=$2, updated_at=now() WHERE id=$1 RETURNING *`, [contact.id, `sms_keyword:${kw.keyword}`])).rows[0];
            if (contact.consent_status !== 'opted_out') await client.query(`INSERT INTO contact_group_members(group_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, [kw.group_id, contact.id]);
            else action = 'join_refused_opted_out';
          }
          if (kw.reply_message && kw.reply_sender_id && contact?.consent_status !== 'opted_out') {
            const s = (await client.query(`SELECT sender FROM sender_ids WHERE id=$1 AND status='approved'`, [kw.reply_sender_id])).rows[0];
            if (s) { replySender = s.sender; replyText = personalise(kw.reply_message, contact || { phone_number: from }); }
          }
        }
        // Confirmation replies for STOP/START go out from the organisation's approved sender, if it has one.
        if ((isStop || isStart) && !replyText) {
          const s = (await client.query(`SELECT sender FROM sender_ids WHERE tenant_id=$1 AND status='approved' ORDER BY approved_at NULLS LAST LIMIT 1`, [route.tenant_id])).rows[0];
          if (s) { replySender = s.sender; replyText = isStop ? 'You have been unsubscribed and will not receive further messages. Reply START to subscribe again.' : 'You are subscribed again. Reply STOP to unsubscribe.'; }
        }
        let replyId: string | null = null;
        if (replyText && replySender) {
          const pid = await smsProviderId();
          if (pid) replyId = (await client.query(`INSERT INTO sms_messages(tenant_id,provider_id,contact_id,phone_number,sender,body,status,queued_at,origin) VALUES($1,$2,$3,$4,$5,$6,'queued',now(),'auto_reply') RETURNING id`, [route.tenant_id, pid, contact?.id || null, from, replySender, replyText])).rows[0].id;
        }
        const row = (await client.query(`INSERT INTO sms_inbound(tenant_id,from_number,to_number,body,keyword,keyword_id,contact_id,action_taken,reply_message_id,provider_message_id,simulated)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [route.tenant_id, from, to, String(msg.body).slice(0, 1600), kw?.keyword || (isStop || isStart ? w1 : null), kw?.id || null, contact?.id || null, action, replyId, msg.providerMessageId || null, Boolean(msg.simulated)])).rows[0];
        await client.query('COMMIT');
        return { inbound: row, replied: Boolean(replyId) };
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    });
  }

  app.post('/api/v1/webhooks/sms-inbound/:providerCode', asyncRoute(async (req, res) => {
    if (!webhookAuthorised(req, res)) return;
    const b = req.body || {}; const from = b.from ?? b.From ?? b.msisdn; const to = b.to ?? b.To ?? b.shortCode; const text = b.text ?? b.message ?? b.Content ?? '';
    if (!from || !to || typeof text !== 'string' || text.length > 1600) return res.status(400).json({ error: 'invalid_inbound_message' });
    const r = await handleInbound({ from: String(from), to: String(to), body: text, providerMessageId: b.messageId ? String(b.messageId).slice(0, 120) : null });
    res.status(r ? 200 : 202).json({ received: true, routed: Boolean(r) });
  }));

  app.get('/api/v1/sms/inbound-numbers', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    res.json({ numbers: (await db.query('SELECT * FROM inbound_numbers WHERE tenant_id=$1 ORDER BY created_at', [t])).rows });
  }));
  app.post('/api/v1/sms/inbound-numbers', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const raw = String(req.body?.number || '').replace(/\s/g, ''); const number = /^0\d{9}$/.test(raw) ? normalisePhone(raw)! : raw;
    if (!/^\+?[0-9]{3,15}$/.test(number)) return res.status(400).json({ error: 'validation_error', message: 'Enter a short code (e.g. 1402) or a phone number.' });
    try {
      const r = (await db.query(`INSERT INTO inbound_numbers(tenant_id,number,is_shared,label,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *`, [t, number, Boolean(req.body?.shared), String(req.body?.label || '').slice(0, 80) || null, req.auth!.userId])).rows[0];
      await writeAudit(db, req.auth!.userId, t, 'sms.inbound_number.add', 'inbound_number', r.id, req);
      res.status(201).json({ number: r, note: 'Messages reach this platform only after the network or aggregator points this number at your webhook.' });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'number_taken', message: 'That number is already registered as a dedicated number.' }); throw e; }
  }));
  app.delete('/api/v1/sms/inbound-numbers/:id', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const r = await db.query('DELETE FROM inbound_numbers WHERE id=$1 AND tenant_id=$2', [req.params.id, t]);
    res.status(r.rowCount ? 200 : 404).json({ deleted: Boolean(r.rowCount) });
  }));

  app.get('/api/v1/sms/keywords', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    res.json({ keywords: (await db.query(`SELECT k.*, g.name AS group_name, s.sender AS reply_sender, (SELECT count(*)::int FROM sms_inbound i WHERE i.keyword_id=k.id) AS received
      FROM sms_keywords k LEFT JOIN contact_groups g ON g.id=k.group_id LEFT JOIN sender_ids s ON s.id=k.reply_sender_id WHERE k.tenant_id=$1 ORDER BY k.keyword`, [t])).rows, reserved: [...STOP_WORDS, ...START_WORDS, 'HELP'] });
  }));
  app.post('/api/v1/sms/keywords', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const b = req.body || {}; const keyword = String(b.keyword || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{2,20}$/.test(keyword)) return res.status(400).json({ error: 'validation_error', message: 'Keyword: 2–20 letters or digits, no spaces.' });
    if ([...STOP_WORDS, ...START_WORDS, 'HELP'].includes(keyword)) return res.status(400).json({ error: 'reserved_keyword', message: `${keyword} is reserved for opt-out handling.` });
    if (!['auto_reply', 'join_group', 'inbox_only'].includes(b.action)) return res.status(400).json({ error: 'validation_error', message: 'Choose what happens: auto_reply, join_group or inbox_only.' });
    const num = UUID.test(String(b.inboundNumberId)) ? (await db.query('SELECT * FROM inbound_numbers WHERE id=$1 AND tenant_id=$2', [b.inboundNumberId, t])).rows[0] : null;
    if (!num) return res.status(404).json({ error: 'inbound_number_not_found', message: 'Add the short code or number first.' });
    if (b.action === 'join_group' && !(UUID.test(String(b.groupId)) && (await db.query('SELECT 1 FROM contact_groups WHERE id=$1 AND tenant_id=$2', [b.groupId, t])).rowCount)) return res.status(400).json({ error: 'validation_error', message: 'Choose the group people join.' });
    const reply = typeof b.replyMessage === 'string' && b.replyMessage.trim() ? b.replyMessage.trim().slice(0, 480) : null;
    let senderId: string | null = null;
    if (reply) {
      const s = UUID.test(String(b.replySenderId)) ? (await db.query(`SELECT id FROM sender_ids WHERE id=$1 AND tenant_id=$2 AND status='approved'`, [b.replySenderId, t])).rows[0] : null;
      if (!s) return res.status(409).json({ error: 'sender_id_not_approved', message: 'Automatic replies need an approved sender ID.' });
      senderId = s.id;
    }
    if (b.action === 'auto_reply' && !reply) return res.status(400).json({ error: 'validation_error', message: 'Write the automatic reply.' });
    try {
      const r = (await db.query(`INSERT INTO sms_keywords(tenant_id,inbound_number_id,number,keyword,action,reply_message,reply_sender_id,group_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [t, num.id, num.number, keyword, b.action, reply, senderId, b.action === 'join_group' ? b.groupId : null, req.auth!.userId])).rows[0];
      await writeAudit(db, req.auth!.userId, t, 'sms.keyword.create', 'sms_keyword', r.id, req);
      res.status(201).json({ keyword: r });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'keyword_taken', message: `${keyword} is already in use on ${num.number}.` }); throw e; }
  }));
  app.patch('/api/v1/sms/keywords/:id', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id) || typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'validation_error' });
    const r = await db.query('UPDATE sms_keywords SET enabled=$3 WHERE id=$1 AND tenant_id=$2 RETURNING *', [req.params.id, t, req.body.enabled]);
    if (!r.rowCount) return res.status(404).json({ error: 'not_found' }); res.json({ keyword: r.rows[0] });
  }));
  app.delete('/api/v1/sms/keywords/:id', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const r = await db.query('DELETE FROM sms_keywords WHERE id=$1 AND tenant_id=$2', [req.params.id, t]);
    res.status(r.rowCount ? 200 : 404).json({ deleted: Boolean(r.rowCount) });
  }));

  app.get('/api/v1/sms/inbox', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const rows = (await db.query(`SELECT i.*, c.full_name, c.consent_status FROM sms_inbound i LEFT JOIN contacts c ON c.id=i.contact_id WHERE i.tenant_id=$1 ORDER BY i.received_at DESC LIMIT 200`, [t])).rows;
    res.json({ messages: rows, unread: rows.filter(r => !r.read_at).length });
  }));
  app.post('/api/v1/sms/inbox/:id/read', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    await db.query('UPDATE sms_inbound SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND tenant_id=$2', [req.params.id, t]); res.json({ read: true });
  }));
  app.post('/api/v1/sms/inbox/:id/reply', authenticate, requirePermission('sms:send'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const m = (await db.query(`SELECT i.*, c.consent_status FROM sms_inbound i LEFT JOIN contacts c ON c.id=i.contact_id WHERE i.id=$1 AND i.tenant_id=$2`, [req.params.id, t])).rows[0];
    if (!m) return res.status(404).json({ error: 'not_found' });
    if (m.consent_status === 'opted_out') return res.status(409).json({ error: 'opted_out', message: 'This person has opted out.' });
    const text = String(req.body?.message || '').trim(); if (!text || text.length > 1600) return res.status(400).json({ error: 'validation_error', message: 'Write a reply (up to 1600 characters).' });
    const s = UUID.test(String(req.body?.senderId)) ? (await db.query(`SELECT sender FROM sender_ids WHERE id=$1 AND tenant_id=$2 AND status='approved'`, [req.body.senderId, t])).rows[0] : null;
    if (!s) return res.status(409).json({ error: 'sender_id_not_approved', message: 'Choose an approved sender ID.' });
    const pid = await smsProviderId(); if (!pid) return res.status(409).json({ error: 'provider_unavailable' });
    const r = await db.query(`INSERT INTO sms_messages(tenant_id,provider_id,contact_id,phone_number,sender,body,status,queued_at,origin) VALUES($1,$2,$3,$4,$5,$6,'queued',now(),'inbox_reply') RETURNING id`, [t, pid, m.contact_id, m.from_number, s.sender, text]);
    await db.query('UPDATE sms_inbound SET read_at=COALESCE(read_at,now()) WHERE id=$1', [m.id]);
    res.status(201).json({ messageId: r.rows[0].id, status: 'queued' });
  }));
  /** Lets an organisation test its keywords without a phone: processed exactly like a real inbound message. */
  app.post('/api/v1/sms/inbound/simulate', authenticate, requirePermission('sms:inbound'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const from = normalisePhone(req.body?.from); const to = String(req.body?.to || ''); const body = String(req.body?.body || '');
    if (!from || !to || !body.trim() || body.length > 1600) return res.status(400).json({ error: 'validation_error', message: 'Give a sender phone, your number and a message.' });
    const r = await handleInbound({ from, to, body, simulated: true }, t);
    if (!r) return res.status(404).json({ error: 'unrouted', message: 'No keyword or dedicated number of yours matches that message.' });
    res.json(r);
  }));

  /* =============================== USSD =============================== */
  async function ussdTurn(app_: any, msg: { sessionId: string; msisdn: string; input: string; simulated?: boolean }) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const org = (await client.query('SELECT display_name FROM tenants WHERE id=$1', [app_.tenant_id])).rows[0]?.display_name || '';
      const s = (await client.query('SELECT * FROM ussd_sessions WHERE app_id=$1 AND provider_session_id=$2 FOR UPDATE', [app_.id, msg.sessionId])).rows[0];
      if (s && s.status !== 'active') { await client.query('ROLLBACK'); return { message: 'This session has ended. Please dial again.', end: true }; }
      const prev: UssdState | null = s ? { node: s.node_id, data: s.data, invalid: s.data.__invalid || 0 } : null;
      const step = ussdStep(app_.definition as UssdDefinition, prev, msg.input || '', { phone: msg.msisdn, org });
      const data = { ...step.state.data, __invalid: step.state.invalid || 0 };
      let sessionId = s?.id;
      if (!s) sessionId = (await client.query(`INSERT INTO ussd_sessions(tenant_id,app_id,provider_session_id,msisdn,node_id,data,steps,status,simulated) VALUES($1,$2,$3,$4,$5,$6,1,$7,$8) RETURNING id`,
        [app_.tenant_id, app_.id, msg.sessionId, msg.msisdn, step.state.node, data, step.end ? 'completed' : 'active', Boolean(msg.simulated)])).rows[0].id;
      else await client.query(`UPDATE ussd_sessions SET node_id=$2, data=$3, steps=steps+1, status=$4, updated_at=now() WHERE id=$1`, [s.id, step.state.node, data, step.end ? 'completed' : 'active']);
      let paymentRef: string | undefined;
      if (step.payment) {
        const network = detectNetwork(msg.msisdn);
        if (!network) { await client.query('COMMIT'); return { message: 'Mobile money payment is not available for this number.', end: true }; }
        const c = await startCollection(client, { tenantId: app_.tenant_id, source: 'ussd', ussdSessionId: sessionId, phone: msg.msisdn, network, amount: step.payment.amount, description: step.payment.description });
        paymentRef = c.provider_reference;
        if (c.status === 'failed') { await client.query('COMMIT'); return { message: 'The payment could not be started. Please try again later.', end: true }; }
      }
      await client.query('COMMIT');
      return { message: step.text, end: step.end, paymentReference: paymentRef };
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }

  app.post('/api/v1/webhooks/ussd/:providerCode', asyncRoute(async (req, res) => {
    if (!webhookAuthorised(req, res)) return;
    const b = req.body || {}; const sessionId = String(b.sessionId || ''); const msisdn = normalisePhone(b.msisdn ?? b.phoneNumber); const code = String(b.serviceCode || '');
    if (!/^[\w-]{4,80}$/.test(sessionId) || !msisdn || !code) return res.status(400).json({ error: 'invalid_ussd_request' });
    const route = (await db.query('SELECT * FROM ussd_app_for_code($1)', [code])).rows[0];
    if (!route) return res.json({ message: 'This service is not available.', end: true });
    const out = await asTenant(route.tenant_id, async () => {
      const a = (await db.query('SELECT * FROM ussd_apps WHERE id=$1', [route.app_id])).rows[0];
      return ussdTurn(a, { sessionId, msisdn, input: String(b.input ?? '').slice(0, 60) });
    });
    res.json({ message: out.message, end: out.end });
  }));

  app.get('/api/v1/ussd/apps', authenticate, requirePermission('ussd:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const apps = (await db.query(`SELECT a.*, (SELECT count(*)::int FROM ussd_sessions s WHERE s.app_id=a.id AND NOT s.simulated) AS live_sessions,
      (SELECT count(*)::int FROM ussd_sessions s WHERE s.app_id=a.id) AS total_sessions FROM ussd_apps a WHERE a.tenant_id=$1 ORDER BY a.created_at`, [t])).rows;
    res.json({ apps, starter: STARTER_USSD });
  }));
  app.post('/api/v1/ussd/apps', authenticate, requirePermission('ussd:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const name = String(req.body?.name || '').trim(); const code = String(req.body?.serviceCode || '').replace(/\s/g, '');
    const def = req.body?.definition ?? STARTER_USSD;
    if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'validation_error', message: 'Name the app (2–80 characters).' });
    if (!/^\*[0-9]{2,4}(\*[0-9]{1,5})*#$/.test(code)) return res.status(400).json({ error: 'validation_error', message: 'USSD code looks like *713*45#.' });
    const errs = validateUssd(def); if (errs.length) return res.status(400).json({ error: 'invalid_definition', message: errs[0], errors: errs });
    try {
      const r = (await db.query(`INSERT INTO ussd_apps(tenant_id,name,service_code,definition,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *`, [t, name, code, def, req.auth!.userId])).rows[0];
      await writeAudit(db, req.auth!.userId, t, 'ussd.app.create', 'ussd_app', r.id, req);
      res.status(201).json({ app: r });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'app_exists', message: 'An app with that name already exists.' }); throw e; }
  }));
  app.patch('/api/v1/ussd/apps/:id', authenticate, requirePermission('ussd:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const cur = (await db.query('SELECT * FROM ussd_apps WHERE id=$1 AND tenant_id=$2', [req.params.id, t])).rows[0];
    if (!cur) return res.status(404).json({ error: 'not_found' });
    const def = req.body?.definition ?? cur.definition; const status = req.body?.status ?? cur.status;
    if (!['draft', 'active', 'paused'].includes(status)) return res.status(400).json({ error: 'validation_error' });
    const errs = validateUssd(def); if (errs.length) return res.status(400).json({ error: 'invalid_definition', message: errs[0], errors: errs });
    try {
      const r = (await db.query('UPDATE ussd_apps SET definition=$3, status=$4, updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING *', [cur.id, t, def, status])).rows[0];
      if (status !== cur.status) await writeAudit(db, req.auth!.userId, t, `ussd.app.${status}`, 'ussd_app', cur.id, req);
      res.json({ app: r, note: status === 'active' ? 'Live on this platform. Callers reach it only after the network or aggregator routes this USSD code to your webhook.' : undefined });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'code_in_use', message: 'Another live app already uses this USSD code.' }); throw e; }
  }));
  app.post('/api/v1/ussd/apps/:id/simulate', authenticate, requirePermission('ussd:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const a = (await db.query('SELECT * FROM ussd_apps WHERE id=$1 AND tenant_id=$2', [req.params.id, t])).rows[0];
    if (!a) return res.status(404).json({ error: 'not_found' });
    const sessionId = String(req.body?.sessionId || ''); const msisdn = normalisePhone(req.body?.msisdn || '0240000000');
    if (!/^sim-[\w-]{4,60}$/.test(sessionId) || !msisdn) return res.status(400).json({ error: 'validation_error', message: 'Simulator sessions start with "sim-".' });
    res.json(await ussdTurn(a, { sessionId, msisdn, input: String(req.body?.input ?? '').slice(0, 60), simulated: true }));
  }));

  /* =============================== Payment collection =============================== */
  const payUrl = (code: string) => `${appBaseUrl()}/pay/${code}`;
  const pendingSum = async (invoiceId: string) => Number((await db.query(`SELECT COALESCE(sum(amount),0) s FROM collections WHERE invoice_id=$1 AND status='pending' AND created_at > now() - interval '15 minutes'`, [invoiceId])).rows[0].s);

  app.get('/api/v1/collect/invoices', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const rows = (await db.query('SELECT * FROM invoices WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 200', [t])).rows;
    res.json({ invoices: rows.map(r => ({ ...r, pay_url: payUrl(r.public_code) })) });
  }));
  app.post('/api/v1/collect/invoices', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const b = req.body || {}; const amount = money(b.amount); const min = b.minInstallment === undefined || b.minInstallment === null || b.minInstallment === '' ? null : money(b.minInstallment);
    const phone = b.customerPhone ? normalisePhone(b.customerPhone) : null;
    if (!(amount >= 1 && amount <= 1000000)) return res.status(400).json({ error: 'validation_error', message: 'Amount must be between GHS 1 and 1,000,000 (two decimals at most).' });
    if (typeof b.customerName !== 'string' || b.customerName.trim().length < 2 || typeof b.description !== 'string' || b.description.trim().length < 2) return res.status(400).json({ error: 'validation_error', message: 'Customer name and description are required.' });
    if (b.customerPhone && !phone) return res.status(400).json({ error: 'validation_error', message: 'Customer phone is not valid.' });
    if (b.allowInstallments && min !== null && !(min >= 1 && min <= amount)) return res.status(400).json({ error: 'validation_error', message: 'Minimum instalment must be between GHS 1 and the invoice amount.' });
    if (b.dueDate && !(typeof b.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.dueDate))) return res.status(400).json({ error: 'validation_error', message: 'Due date must be YYYY-MM-DD.' });
    const n = Number((await db.query('SELECT count(*) n FROM invoices WHERE tenant_id=$1', [t])).rows[0].n) + 1;
    const r = (await db.query(`INSERT INTO invoices(tenant_id,invoice_number,public_code,customer_name,customer_phone,customer_email,description,amount,allow_installments,min_installment,due_date,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [t, `INV-${String(n).padStart(5, '0')}`, publicCode(), b.customerName.trim().slice(0, 120), phone, typeof b.customerEmail === 'string' ? b.customerEmail.slice(0, 160) : null, b.description.trim().slice(0, 500), amount, Boolean(b.allowInstallments), b.allowInstallments ? min : null, b.dueDate || null, req.auth!.userId])).rows[0];
    await writeAudit(db, req.auth!.userId, t, 'collect.invoice.create', 'invoice', r.id, req);
    res.status(201).json({ invoice: { ...r, pay_url: payUrl(r.public_code) } });
  }));
  app.post('/api/v1/collect/invoices/:id/send', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const inv = (await db.query(`SELECT i.*, t.display_name FROM invoices i JOIN tenants t ON t.id=i.tenant_id WHERE i.id=$1 AND i.tenant_id=$2`, [req.params.id, t])).rows[0];
    if (!inv) return res.status(404).json({ error: 'not_found' });
    if (!inv.customer_phone) return res.status(400).json({ error: 'no_phone', message: 'This invoice has no customer phone number.' });
    if (['paid', 'cancelled'].includes(inv.status)) return res.status(409).json({ error: 'invoice_closed' });
    const s = (await db.query(`SELECT sender FROM sender_ids WHERE tenant_id=$1 AND status='approved' ORDER BY approved_at NULLS LAST LIMIT 1`, [t])).rows[0];
    if (!s) return res.status(409).json({ error: 'sender_id_not_approved', message: 'You need an approved sender ID to text invoices.' });
    const pid = await smsProviderId(); if (!pid) return res.status(409).json({ error: 'provider_unavailable' });
    const due = Number(inv.amount) - Number(inv.amount_paid);
    const text = `${inv.display_name}: invoice ${inv.invoice_number} for ${inv.description.slice(0, 60)}. Amount due GHS ${due.toFixed(2)}. Pay with mobile money: ${payUrl(inv.public_code)}`;
    const m = await db.query(`INSERT INTO sms_messages(tenant_id,provider_id,phone_number,sender,body,status,queued_at,origin) VALUES($1,$2,$3,$4,$5,'queued',now(),'invoice') RETURNING id`, [t, pid, inv.customer_phone, s.sender, text]);
    await db.query('UPDATE invoices SET sent_at=now(), updated_at=now() WHERE id=$1', [inv.id]);
    res.json({ sent: true, messageId: m.rows[0].id });
  }));
  app.post('/api/v1/collect/invoices/:id/cancel', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const r = await db.query(`UPDATE invoices SET status='cancelled', updated_at=now() WHERE id=$1 AND tenant_id=$2 AND status='open' RETURNING id`, [req.params.id, t]);
    if (!r.rowCount) return res.status(409).json({ error: 'not_cancellable', message: 'Only unpaid invoices can be cancelled.' });
    await writeAudit(db, req.auth!.userId, t, 'collect.invoice.cancel', 'invoice', req.params.id, req);
    res.json({ cancelled: true });
  }));

  app.get('/api/v1/collect/links', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const rows = (await db.query(`SELECT l.*, COALESCE((SELECT sum(amount) FROM collections c WHERE c.link_id=l.id AND c.status='successful'),0) AS collected,
      (SELECT count(*)::int FROM collections c WHERE c.link_id=l.id AND c.status='successful') AS payments FROM payment_links l WHERE l.tenant_id=$1 ORDER BY l.created_at DESC`, [t])).rows;
    res.json({ links: rows.map(r => ({ ...r, pay_url: payUrl(r.public_code) })) });
  }));
  app.post('/api/v1/collect/links', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const b = req.body || {}; const fixed = b.amount === undefined || b.amount === null || b.amount === '' ? null : money(b.amount); const min = b.minAmount ? money(b.minAmount) : 1;
    if (typeof b.title !== 'string' || b.title.trim().length < 2) return res.status(400).json({ error: 'validation_error', message: 'Give the link a title.' });
    if (fixed !== null && !(fixed >= 1 && fixed <= 1000000)) return res.status(400).json({ error: 'validation_error', message: 'Amount must be between GHS 1 and 1,000,000.' });
    if (!(min >= 1 && min <= 1000000)) return res.status(400).json({ error: 'validation_error', message: 'Minimum must be at least GHS 1.' });
    const r = (await db.query(`INSERT INTO payment_links(tenant_id,public_code,title,description,amount,min_amount,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [t, publicCode(), b.title.trim().slice(0, 120), typeof b.description === 'string' ? b.description.slice(0, 500) : null, fixed, min, req.auth!.userId])).rows[0];
    await writeAudit(db, req.auth!.userId, t, 'collect.link.create', 'payment_link', r.id, req);
    res.status(201).json({ link: { ...r, pay_url: payUrl(r.public_code) } });
  }));
  app.patch('/api/v1/collect/links/:id', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id) || typeof req.body?.active !== 'boolean') return res.status(400).json({ error: 'validation_error' });
    const r = await db.query('UPDATE payment_links SET active=$3 WHERE id=$1 AND tenant_id=$2 RETURNING *', [req.params.id, t, req.body.active]);
    if (!r.rowCount) return res.status(404).json({ error: 'not_found' }); res.json({ link: r.rows[0] });
  }));

  app.get('/api/v1/collect/payments', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    res.json({ payments: (await db.query(`SELECT c.*, i.invoice_number, l.title AS link_title FROM collections c LEFT JOIN invoices i ON i.id=c.invoice_id LEFT JOIN payment_links l ON l.id=c.link_id WHERE c.tenant_id=$1 ORDER BY c.created_at DESC LIMIT 200`, [t])).rows, provider: collectProvider() });
  }));
  app.get('/api/v1/collect/insights', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const [tot, bySource, byNet, top, ret, daily, inv] = await Promise.all([
      db.query(`SELECT status, count(*)::int n, COALESCE(sum(amount),0)::float amount FROM collections WHERE tenant_id=$1 GROUP BY status`, [t]),
      db.query(`SELECT source, COALESCE(sum(amount),0)::float amount, count(*)::int n FROM collections WHERE tenant_id=$1 AND status='successful' GROUP BY source`, [t]),
      db.query(`SELECT network, COALESCE(sum(amount),0)::float amount, count(*)::int n FROM collections WHERE tenant_id=$1 AND status='successful' GROUP BY network`, [t]),
      db.query(`SELECT payer_phone, max(payer_name) AS payer_name, count(*)::int payments, sum(amount)::float total FROM collections WHERE tenant_id=$1 AND status='successful' GROUP BY payer_phone ORDER BY total DESC LIMIT 5`, [t]),
      db.query(`SELECT count(*) FILTER (WHERE n>1)::int returning_payers, count(*)::int payers FROM (SELECT payer_phone, count(*) n FROM collections WHERE tenant_id=$1 AND status='successful' GROUP BY payer_phone) x`, [t]),
      db.query(`SELECT to_char(d,'YYYY-MM-DD') AS day, COALESCE(sum(c.amount),0)::float amount FROM generate_series(current_date - 13, current_date, interval '1 day') d
        LEFT JOIN collections c ON c.tenant_id=$1 AND c.status='successful' AND c.completed_at::date = d::date GROUP BY d ORDER BY d`, [t]),
      db.query(`SELECT count(*) FILTER (WHERE status IN ('open','partially_paid'))::int outstanding_count, COALESCE(sum(amount-amount_paid) FILTER (WHERE status IN ('open','partially_paid')),0)::float outstanding,
        count(*) FILTER (WHERE status IN ('open','partially_paid') AND due_date < current_date)::int overdue FROM invoices WHERE tenant_id=$1`, [t]),
    ]);
    const by = Object.fromEntries(tot.rows.map(r => [r.status, r]));
    const ok = by.successful || { n: 0, amount: 0 }; const all = tot.rows.reduce((a, r) => a + r.n, 0);
    res.json({
      collected: ok.amount, successfulPayments: ok.n, pendingPayments: by.pending?.n || 0, failedPayments: by.failed?.n || 0,
      successRate: all ? +(ok.n / all * 100).toFixed(1) : 0, bySource: bySource.rows, byNetwork: byNet.rows.map(r => ({ ...r, name: NETWORK_NAMES[r.network] })),
      topPayers: top.rows.map(r => ({ ...r, payer_phone: maskPhone(r.payer_phone) })), returningPayers: ret.rows[0].returning_payers, uniquePayers: ret.rows[0].payers,
      daily: daily.rows, invoices: inv.rows[0], currency: 'GHS',
    });
  }));
  /** Test provider only: stands in for the payer approving or declining the prompt on their phone. */
  app.post('/api/v1/collect/payments/:id/simulate', authenticate, requirePermission('payments:collect'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id) || !['successful', 'failed'].includes(req.body?.outcome)) return res.status(400).json({ error: 'validation_error' });
    const c = (await db.query('SELECT * FROM collections WHERE id=$1 AND tenant_id=$2', [req.params.id, t])).rows[0];
    if (!c) return res.status(404).json({ error: 'not_found' });
    if (c.provider_code !== 'mock') return res.status(409).json({ error: 'real_provider', message: 'Real payments are confirmed only by the payment provider.' });
    const r = await completeCollection(db, c.id, { status: req.body.outcome, reason: req.body.outcome === 'failed' ? 'declined_by_payer (test)' : undefined });
    await writeAudit(db, req.auth!.userId, t, `collect.payment.simulate_${req.body.outcome}`, 'collection', c.id, req);
    res.json({ status: r?.collection.status, changed: r?.changed });
  }));

  app.post('/api/v1/webhooks/payments/:providerCode', asyncRoute(async (req, res) => {
    if (!webhookAuthorised(req, res)) return;
    const ref = String(req.body?.reference || ''); const status = req.body?.status;
    if (!/^(TXR|UCP)[0-9A-F]{16}$/.test(ref) || !['successful', 'failed'].includes(status)) return res.status(400).json({ error: 'invalid_callback' });
    const target = (await db.query('SELECT * FROM collection_for_reference($1)', [ref])).rows[0];
    if (!target) return res.status(404).json({ error: 'unknown_reference' });
    const r = await asTenant(target.tenant_id, async () => {
      const c = (await db.query('SELECT provider_code FROM collections WHERE id=$1', [target.collection_id])).rows[0];
      if (c.provider_code !== req.params.providerCode) return 'wrong_provider';
      return completeCollection(db, target.collection_id, { status, reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined });
    });
    if (r === 'wrong_provider') return res.status(409).json({ error: 'provider_mismatch' });
    res.json({ received: true, changed: Boolean((r as any)?.changed) });
  }));

  /**
   * Paystack webhook. Authenticated by Paystack's signature over the exact bytes received (see paystack.ts).
   * Answers 200 quickly once the signature is good; the payment is only counted when the amount and currency match.
   */
  app.post('/api/v1/webhooks/paystack', asyncRoute(async (req, res) => {
    if (!process.env.PAYSTACK_SECRET_KEY) return res.status(503).json({ error: 'webhook_not_configured' });
    if (!paystackSignatureValid((req as any).rawBody, name => req.get(name) || undefined)) return res.status(401).json({ error: 'invalid_signature' });
    const event = String(req.body?.event || ''); const data = req.body?.data || {};
    const ref = String(data.reference || '');
    if (!['charge.success', 'charge.failed'].includes(event) || !/^(TXR|UCP)[0-9A-F]{16}$/.test(ref)) return res.json({ received: true, ignored: true });
    const target = (await db.query('SELECT * FROM collection_for_reference($1)', [ref])).rows[0];
    if (!target) return res.json({ received: true, ignored: true });
    const r = await asTenant(target.tenant_id, async () => {
      const c = (await db.query('SELECT id, provider_code, amount, status FROM collections WHERE id=$1', [target.collection_id])).rows[0];
      if (!c || c.provider_code !== 'paystack') return 'wrong_provider' as const;
      const outcome = event === 'charge.failed' ? { status: 'failed' as const, reason: 'paystack_failed' } : paystackOutcome(data, Number(c.amount));
      if (outcome.status === 'review') {
        await db.query(`UPDATE collections SET failure_reason=$2 WHERE id=$1 AND status='pending'`, [c.id, outcome.reason]);
        console.error(`[payments] ${ref}: Paystack reports success but the amount or currency differs; held for review.`);
        return 'review' as const;
      }
      if (outcome.status === 'pending') return 'pending' as const;
      return completeCollection(db, c.id, outcome);
    });
    res.json({ received: true, changed: typeof r === 'object' && Boolean(r?.changed), ...(typeof r === 'string' ? { note: r } : {}) });
  }));

  /* ---- Public pay page (no sign-in): customers pay an invoice or payment link ---- */
  async function loadTarget(code: string) {
    if (!PAY_CODE.test(code)) return null;
    const t = (await db.query('SELECT * FROM payment_target($1)', [code])).rows[0];
    if (!t) return null;
    return asTenant(t.tenant_id, async () => {
      const org = (await db.query('SELECT display_name FROM tenants WHERE id=$1', [t.tenant_id])).rows[0].display_name;
      if (t.kind === 'invoice') {
        const i = (await db.query('SELECT * FROM invoices WHERE id=$1', [t.target_id])).rows[0];
        const due = +(Number(i.amount) - Number(i.amount_paid)).toFixed(2);
        return { t, row: i, view: { kind: 'invoice', organisation: org, title: `Invoice ${i.invoice_number}`, description: i.description, customerName: i.customer_name, currency: 'GHS', amount: Number(i.amount), amountPaid: Number(i.amount_paid), amountDue: due,
          fixedAmount: i.allow_installments ? null : due, minAmount: i.allow_installments ? Math.min(Number(i.min_installment || 1), due) : due, maxAmount: due, dueDate: i.due_date, status: i.status, payable: ['open', 'partially_paid'].includes(i.status) && due >= 1 } };
      }
      const l = (await db.query('SELECT * FROM payment_links WHERE id=$1', [t.target_id])).rows[0];
      return { t, row: l, view: { kind: 'link', organisation: org, title: l.title, description: l.description, currency: 'GHS', fixedAmount: l.amount === null ? null : Number(l.amount), minAmount: Number(l.min_amount), maxAmount: 10000, status: l.active ? 'open' : 'closed', payable: l.active } };
    });
  }
  app.get('/api/v1/public/pay/:code', asyncRoute(async (req, res) => {
    const x = await loadTarget(req.params.code); if (!x) return res.status(404).json({ error: 'not_found', message: 'This payment page does not exist.' });
    res.json({ ...x.view, networks: NETWORKS.map(n => ({ code: n, name: NETWORK_NAMES[n] })), testMode: collectProvider() === 'mock' });
  }));
  app.post('/api/v1/public/pay/:code', asyncRoute(async (req, res) => {
    if (await bucket('pay-ip', String(req.ip), 10 * 60_000) > 20) return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Please wait a few minutes.' });
    const x = await loadTarget(req.params.code); if (!x) return res.status(404).json({ error: 'not_found' });
    if (!x.view.payable) return res.status(409).json({ error: 'not_payable', message: 'This payment page is closed.' });
    const phone = normalisePhone(req.body?.phone); if (!phone || !phone.startsWith('+233')) return res.status(400).json({ error: 'validation_error', message: 'Enter a Ghana mobile money number.' });
    const network = NETWORKS.includes(req.body?.network) ? req.body.network : detectNetwork(phone);
    if (!network) return res.status(400).json({ error: 'validation_error', message: 'Choose your mobile money network.' });
    if (await bucket('pay-phone', phone, 10 * 60_000) > 5) return res.status(429).json({ error: 'rate_limited', message: 'Too many payment prompts for this number. Please wait a few minutes.' });
    const amount = x.view.fixedAmount ?? money(req.body?.amount);
    if (!(amount >= x.view.minAmount && amount <= x.view.maxAmount)) return res.status(400).json({ error: 'validation_error', message: `Enter an amount between GHS ${x.view.minAmount.toFixed(2)} and GHS ${x.view.maxAmount.toFixed(2)}.` });
    const out = await asTenant(x.t.tenant_id, async () => {
      if (x.t.kind === 'invoice' && amount > x.view.amountDue! - await pendingSum(x.t.target_id) + 0.001) return { busy: true } as const;
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const c = await startCollection(client, { tenantId: x.t.tenant_id, source: x.t.kind === 'invoice' ? 'invoice' : 'link', invoiceId: x.t.kind === 'invoice' ? x.t.target_id : null, linkId: x.t.kind === 'link' ? x.t.target_id : null,
          phone, name: typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) || null : null, network, amount, description: x.view.title });
        await client.query('COMMIT'); return { c } as const;
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    });
    if ('busy' in out) return res.status(409).json({ error: 'payment_in_progress', message: 'A payment for this invoice is already waiting for approval. Approve it on your phone or try again in 15 minutes.' });
    if (out.c.status === 'failed') return res.status(502).json({ error: 'provider_rejected', message: 'The payment could not be started. Please try again.' });
    res.status(201).json({ reference: out.c.provider_reference, status: 'pending', message: `Check your phone: approve GHS ${amount.toFixed(2)} on ${NETWORK_NAMES[network]} with your PIN.` });
  }));
  app.get('/api/v1/public/pay/:code/status/:reference', asyncRoute(async (req, res) => {
    if (!PAY_CODE.test(req.params.code) || !/^(TXR|UCP)[0-9A-F]{16}$/.test(req.params.reference)) return res.status(404).json({ error: 'not_found' });
    const t = (await db.query('SELECT * FROM payment_target($1)', [req.params.code])).rows[0];
    const ref = (await db.query('SELECT * FROM collection_for_reference($1)', [req.params.reference])).rows[0];
    if (!t || !ref || t.tenant_id !== ref.tenant_id) return res.status(404).json({ error: 'not_found' });
    const c = await asTenant(t.tenant_id, async () => (await db.query('SELECT status, amount, failure_reason, invoice_id, link_id FROM collections WHERE id=$1', [ref.collection_id])).rows[0]);
    if ((c.invoice_id || c.link_id) !== t.target_id) return res.status(404).json({ error: 'not_found' });
    res.json({ status: c.status, amount: Number(c.amount) });
  }));
}
