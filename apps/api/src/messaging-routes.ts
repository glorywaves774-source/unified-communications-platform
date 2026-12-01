import crypto from 'node:crypto';
import type express from 'express';
import type { Pool } from 'pg';
import { requirePermission, writeAudit } from './auth.js';
import { runWithTenantContext } from './tenant-context.js';
import {
  adapters, maskPhone, MERGE_FIELDS, normalisePhone, optOutLine, queueCampaignMessages, renderMessage, smsSegments, templateVariables, verifyOptOutToken,
} from './messaging.js';

type Handler = (req: express.Request, res: express.Response) => Promise<any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECURRENCES = ['none', 'daily', 'weekly', 'biweekly', 'monthly'];
const API_SCOPES = ['sms:send', 'sms:read', 'otp:send', 'otp:verify'];
const isUuidList = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string' && UUID.test(x));
const csvCell = (v: unknown) => { let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const otpKey = () => crypto.createHash('sha256').update('ucp-otp:' + (process.env.JWT_SECRET || 'development-only-change-this-secret-before-deploying-ucp')).digest();

declare global { namespace Express { interface Request { apiKey?: { id: string; tenantId: string; scopes: string[] } } } }

export function mountMessaging(app: express.Express, db: Pool, authenticate: express.RequestHandler, asyncRoute: (fn: Handler) => express.RequestHandler) {
  const tenantOf = (req: express.Request, res: express.Response) => {
    const t = req.auth?.tenantId; if (!t) { res.status(409).json({ error: 'organisation_required', message: 'Select an organisation first.' }); return null; } return t;
  };
  // A provider is only offered when its adapter is registered (credentials present); the test provider never in production.
  const provider = async (code?: string) => {
    const row = (await db.query(`SELECT * FROM sms_providers WHERE code=$1 AND status IN ('active','degraded')`, [code || process.env.SMS_DEFAULT_PROVIDER || 'mock'])).rows[0];
    if (!row || !adapters[row.adapter_type] || (row.adapter_type === 'mock' && process.env.NODE_ENV === 'production')) return null;
    return row;
  };
  async function bucket(scope: string, identity: string, windowMs: number) {
    const ws = Math.floor(Date.now() / windowMs) * windowMs;
    const r = await db.query(`INSERT INTO rate_limit_buckets(bucket_key,window_started_at,request_count,expires_at) VALUES($1,to_timestamp($2/1000.0),1,to_timestamp(($2+$3)/1000.0))
      ON CONFLICT(bucket_key) DO UPDATE SET request_count=rate_limit_buckets.request_count+1 RETURNING request_count`, [`${scope}:${sha256(identity)}:${ws}`, ws, windowMs]);
    return Number(r.rows[0].request_count);
  }

  /* ============================ Contacts (profile fields) ============================ */
  app.patch('/api/v1/sms/contacts/:id', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'contact_not_found' });
    const b = req.body || {}; const sets: string[] = []; const vals: unknown[] = [];
    const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length + 2}`); };
    for (const [k, col] of [['firstName', 'first_name'], ['lastName', 'last_name'], ['fullName', 'full_name']] as const)
      if (k in b) { if (b[k] !== null && (typeof b[k] !== 'string' || b[k].length > 80)) return res.status(400).json({ error: 'validation_error', message: `${k} is invalid.` }); add(col, b[k]?.trim() || null); }
    if ('dateOfBirth' in b) { if (b.dateOfBirth !== null && b.dateOfBirth !== '' && !(typeof b.dateOfBirth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.dateOfBirth) && !Number.isNaN(Date.parse(b.dateOfBirth)))) return res.status(400).json({ error: 'validation_error', message: 'dateOfBirth must be YYYY-MM-DD.' }); add('date_of_birth', b.dateOfBirth || null); }
    if ('customFields' in b) { if (typeof b.customFields !== 'object' || Array.isArray(b.customFields) || JSON.stringify(b.customFields).length > 4000) return res.status(400).json({ error: 'validation_error', message: 'customFields must be an object.' }); add('custom_fields', b.customFields); }
    if (!sets.length) return res.status(400).json({ error: 'validation_error', message: 'Nothing to update.' });
    const r = await db.query(`UPDATE contacts SET ${sets.join(',')}, updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING *`, [req.params.id, t, ...vals]);
    if (!r.rowCount) return res.status(404).json({ error: 'contact_not_found' });
    res.json({ contact: r.rows[0] });
  }));

  /* ============================ Contact groups ============================ */
  app.get('/api/v1/sms/groups', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const r = await db.query(`SELECT g.id,g.name,g.description,g.created_at,COUNT(m.contact_id)::int AS member_count,
      COUNT(m.contact_id) FILTER (WHERE c.consent_status<>'opted_out')::int AS reachable_count
      FROM contact_groups g LEFT JOIN contact_group_members m ON m.group_id=g.id LEFT JOIN contacts c ON c.id=m.contact_id
      WHERE g.tenant_id=$1 GROUP BY g.id ORDER BY g.name`, [t]);
    res.json({ groups: r.rows });
  }));
  app.post('/api/v1/sms/groups', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const name = String(req.body?.name || '').trim();
    if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'validation_error', message: 'Group name must be 2–80 characters.' });
    try {
      const g = (await db.query(`INSERT INTO contact_groups(tenant_id,name,description,created_by) VALUES($1,$2,$3,$4) RETURNING *`, [t, name, req.body?.description?.toString().slice(0, 300) || null, req.auth!.userId])).rows[0];
      res.status(201).json({ group: g });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'group_exists', message: 'A group with that name already exists.' }); throw e; }
  }));
  app.post('/api/v1/sms/groups/:id/members', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id) || !isUuidList(req.body?.contactIds) || req.body.contactIds.length > 5000) return res.status(400).json({ error: 'validation_error', message: 'contactIds must be a list of up to 5000 contact ids.' });
    const g = await db.query('SELECT 1 FROM contact_groups WHERE id=$1 AND tenant_id=$2', [req.params.id, t]);
    if (!g.rowCount) return res.status(404).json({ error: 'group_not_found' });
    const r = await db.query(`INSERT INTO contact_group_members(group_id,contact_id) SELECT $1, c.id FROM contacts c WHERE c.tenant_id=$2 AND c.id=ANY($3::uuid[]) ON CONFLICT DO NOTHING`, [req.params.id, t, req.body.contactIds]);
    res.json({ added: r.rowCount });
  }));
  app.get('/api/v1/sms/groups/:id/members', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'group_not_found' });
    const r = await db.query(`SELECT c.id,c.phone_number,c.full_name,c.first_name,c.last_name,c.consent_status FROM contact_group_members m JOIN contacts c ON c.id=m.contact_id JOIN contact_groups g ON g.id=m.group_id WHERE g.id=$1 AND g.tenant_id=$2 ORDER BY c.full_name NULLS LAST LIMIT 1000`, [req.params.id, t]);
    res.json({ members: r.rows });
  }));
  app.delete('/api/v1/sms/groups/:id/members/:contactId', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id) || !UUID.test(req.params.contactId)) return res.status(404).json({ error: 'not_found' });
    const r = await db.query(`DELETE FROM contact_group_members m USING contact_groups g WHERE m.group_id=g.id AND g.tenant_id=$3 AND m.group_id=$1 AND m.contact_id=$2`, [req.params.id, req.params.contactId, t]);
    res.json({ removed: r.rowCount });
  }));
  app.delete('/api/v1/sms/groups/:id', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'group_not_found' });
    const r = await db.query('DELETE FROM contact_groups WHERE id=$1 AND tenant_id=$2', [req.params.id, t]);
    if (!r.rowCount) return res.status(404).json({ error: 'group_not_found' });
    res.json({ deleted: true });
  }));

  /* ============================ Templates ============================ */
  app.get('/api/v1/sms/templates', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    res.json({ templates: (await db.query('SELECT * FROM sms_templates WHERE tenant_id=$1 ORDER BY name', [t])).rows, mergeFields: MERGE_FIELDS });
  }));
  const validTemplate = (name: unknown, body: unknown) => typeof name === 'string' && name.trim().length >= 2 && name.length <= 80 && typeof body === 'string' && body.trim().length >= 1 && body.length <= 1600;
  app.post('/api/v1/sms/templates', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const { name, body } = req.body || {};
    if (!validTemplate(name, body)) return res.status(400).json({ error: 'validation_error', message: 'Template name (2–80) and body (1–1600 characters) are required.' });
    try {
      const r = await db.query(`INSERT INTO sms_templates(tenant_id,name,body,variables,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *`, [t, name.trim(), body, JSON.stringify(templateVariables(body)), req.auth!.userId]);
      res.status(201).json({ template: r.rows[0], segments: smsSegments(body) });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'template_exists', message: 'A template with that name already exists.' }); throw e; }
  }));
  app.patch('/api/v1/sms/templates/:id', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'template_not_found' });
    const cur = (await db.query('SELECT * FROM sms_templates WHERE id=$1 AND tenant_id=$2', [req.params.id, t])).rows[0];
    if (!cur) return res.status(404).json({ error: 'template_not_found' });
    const name = req.body?.name ?? cur.name, body = req.body?.body ?? cur.body;
    if (!validTemplate(name, body)) return res.status(400).json({ error: 'validation_error', message: 'Template name (2–80) and body (1–1600 characters) are required.' });
    const r = await db.query(`UPDATE sms_templates SET name=$3, body=$4, variables=$5, updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING *`, [cur.id, t, name.trim(), body, JSON.stringify(templateVariables(body))]);
    res.json({ template: r.rows[0] });
  }));
  app.delete('/api/v1/sms/templates/:id', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'template_not_found' });
    const r = await db.query('DELETE FROM sms_templates WHERE id=$1 AND tenant_id=$2', [req.params.id, t]);
    if (!r.rowCount) return res.status(404).json({ error: 'template_not_found' });
    res.json({ deleted: true });
  }));
  app.post('/api/v1/sms/templates/preview', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const body = String(req.body?.body ?? ''); if (body.length > 1600) return res.status(400).json({ error: 'validation_error' });
    let contact: any = { phone_number: '+233240000000', full_name: 'Ama Mensah', first_name: 'Ama', last_name: 'Mensah', custom_fields: {} };
    if (req.body?.contactId && UUID.test(req.body.contactId)) contact = (await db.query('SELECT * FROM contacts WHERE id=$1 AND tenant_id=$2', [req.body.contactId, t])).rows[0] || contact;
    let rendered = renderMessage(body, contact);
    if (req.body?.includeOptOutLink) rendered += optOutLine('00000000-0000-0000-0000-000000000000');
    res.json({ rendered, segments: smsSegments(rendered), variables: templateVariables(body) });
  }));

  /* ============================ Campaigns: create, send, cancel, report ============================ */
  app.post('/api/v1/sms/campaigns', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const contactIds = b.contactIds === undefined ? [] : b.contactIds; const groupIds = b.groupIds === undefined ? [] : b.groupIds;
    if (!isUuidList(contactIds) || !isUuidList(groupIds)) return res.status(400).json({ error: 'validation_error', message: 'contactIds and groupIds must be lists of ids.' });
    let message = typeof b.message === 'string' ? b.message : '';
    if (b.templateId) {
      if (!UUID.test(b.templateId)) return res.status(400).json({ error: 'validation_error', message: 'Unknown template.' });
      const tpl = (await db.query('SELECT body FROM sms_templates WHERE id=$1 AND tenant_id=$2', [b.templateId, t])).rows[0];
      if (!tpl) return res.status(404).json({ error: 'template_not_found' });
      if (!message.trim()) message = tpl.body;
    }
    const recurrence = b.recurrence || 'none';
    if (!RECURRENCES.includes(recurrence)) return res.status(400).json({ error: 'validation_error', message: 'recurrence must be none, daily, weekly, biweekly or monthly.' });
    let scheduledAt: Date | null = null;
    if (b.scheduledAt) {
      scheduledAt = new Date(b.scheduledAt);
      if (Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() < Date.now() - 60_000 || scheduledAt.getTime() > Date.now() + 366 * 86400000)
        return res.status(400).json({ error: 'validation_error', message: 'scheduledAt must be a future date within one year.' });
    }
    if (recurrence !== 'none' && !scheduledAt) return res.status(400).json({ error: 'validation_error', message: 'A repeating campaign needs a first send time.' });
    if (name.length < 2 || name.length > 160 || !message.trim() || message.length > 1600 || !b.senderId || (!contactIds.length && !groupIds.length))
      return res.status(400).json({ error: 'validation_error', message: 'Campaign name, message (or template), approved sender ID and at least one contact or group are required.' });
    const sender = UUID.test(String(b.senderId)) ? (await db.query('SELECT * FROM sender_ids WHERE id=$1 AND tenant_id=$2', [b.senderId, t])).rows[0] : null;
    if (!sender) return res.status(404).json({ error: 'sender_id_not_found' });
    if (sender.status !== 'approved') return res.status(409).json({ error: 'sender_id_not_approved', message: 'Only approved sender IDs may be used for an SMS campaign.' });
    const prov = await provider(b.providerCode); if (!prov) return res.status(409).json({ error: 'provider_unavailable', message: 'No active SMS provider adapter is available.' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const eligible = (await client.query(`SELECT DISTINCT c.id, c.phone_number FROM contacts c
        LEFT JOIN contact_group_members m ON m.contact_id=c.id
        WHERE c.tenant_id=$1 AND c.consent_status<>'opted_out' AND (c.id=ANY($2::uuid[]) OR m.group_id=ANY($3::uuid[]))`, [t, contactIds, groupIds])).rows;
      if (!eligible.length) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'no_eligible_contacts', message: 'None of the selected contacts can receive messages (opted out or not found).' }); }
      if (eligible.length > 50000) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'too_many_recipients', message: 'A campaign can have at most 50,000 recipients.' }); }
      const campaign = (await client.query(`INSERT INTO sms_campaigns(tenant_id,name,message,sender_id_id,provider_id,status,total_recipients,scheduled_at,recurrence,template_id,include_opt_out_link,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [t, name, message, sender.id, prov.id, scheduledAt ? 'scheduled' : 'draft', eligible.length, scheduledAt, recurrence, b.templateId || null, Boolean(b.includeOptOutLink), req.auth!.userId])).rows[0];
      await client.query(`INSERT INTO sms_campaign_recipients(campaign_id,contact_id,phone_number) SELECT $1, x.id, x.phone_number FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, phone_number text) ON CONFLICT DO NOTHING`, [campaign.id, JSON.stringify(eligible)]);
      await writeAudit(client, req.auth!.userId, t, 'sms.campaign.create', 'sms_campaign', campaign.id, req);
      await client.query('COMMIT');
      res.status(201).json({ campaign, eligibleRecipients: eligible.length, segments: smsSegments(renderMessage(message, { phone_number: '+233240000000', full_name: 'Ama Mensah' })) });
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }));

  app.post('/api/v1/sms/campaigns/:id/send', authenticate, requirePermission('sms:send'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'campaign_not_found' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const c = (await client.query(`SELECT c.*, s.sender, s.status AS sender_status, sp.code AS provider_code FROM sms_campaigns c JOIN sender_ids s ON s.id=c.sender_id_id JOIN sms_providers sp ON sp.id=c.provider_id WHERE c.id=$1 AND c.tenant_id=$2 FOR UPDATE OF c`, [req.params.id, t])).rows[0];
      if (!c) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'campaign_not_found' }); }
      if (c.status !== 'draft' && !(c.status === 'scheduled' && c.recurrence === 'none')) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'campaign_not_sendable', message: 'Only draft or one-off scheduled campaigns can be sent now.' }); }
      if (c.sender_status !== 'approved') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'sender_id_not_approved' }); }
      const r = await queueCampaignMessages(client, c);
      if (!r.total) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'no_recipients' }); }
      await client.query(`UPDATE sms_campaigns SET status='queued', started_at=COALESCE(started_at,now()), last_run_at=now(), run_count=run_count+1, updated_at=now() WHERE id=$1`, [c.id]);
      await writeAudit(client, req.auth!.userId, t, 'sms.campaign.queue', 'sms_campaign', c.id, req);
      await client.query('COMMIT');
      res.json({ campaignId: c.id, status: 'queued', queued: r.queued, skipped: r.skipped, provider: c.provider_code, message: 'Messages are queued. Delivery is not claimed until provider delivery receipts are received.' });
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }));

  app.post('/api/v1/sms/campaigns/:id/cancel', authenticate, requirePermission('sms:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'campaign_not_found' });
    const r = await db.query(`UPDATE sms_campaigns SET status='cancelled', updated_at=now() WHERE id=$1 AND tenant_id=$2 AND status IN ('draft','scheduled') RETURNING id`, [req.params.id, t]);
    if (!r.rowCount) return res.status(409).json({ error: 'campaign_not_cancellable', message: 'Only draft or scheduled campaigns can be cancelled.' });
    await writeAudit(db, req.auth!.userId, t, 'sms.campaign.cancel', 'sms_campaign', req.params.id, req);
    res.json({ cancelled: true });
  }));

  const reportFor = async (t: string, id: string) => {
    const c = (await db.query(`SELECT c.id,c.name,c.status,c.recurrence,c.scheduled_at,c.run_count,c.last_run_at,c.total_recipients,c.created_at,s.sender FROM sms_campaigns c LEFT JOIN sender_ids s ON s.id=c.sender_id_id WHERE c.id=$1 AND c.tenant_id=$2`, [id, t])).rows[0];
    if (!c) return null;
    const counts = (await db.query(`SELECT status, count(*)::int n FROM sms_messages WHERE campaign_id=$1 AND tenant_id=$2 GROUP BY status`, [id, t])).rows;
    const by: Record<string, number> = { created: 0, queued: 0, submitted: 0, accepted: 0, delivered: 0, failed: 0, expired: 0 };
    for (const r of counts) by[r.status] = r.n;
    const total = Object.values(by).reduce((a, b) => a + b, 0);
    const errors = (await db.query(`SELECT coalesce(error_code,'unknown') AS code, count(*)::int n FROM sms_messages WHERE campaign_id=$1 AND tenant_id=$2 AND status IN ('failed','expired') GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, [id, t])).rows;
    const latency = (await db.query(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM delivered_at - queued_at)) AS p50 FROM sms_messages WHERE campaign_id=$1 AND tenant_id=$2 AND delivered_at IS NOT NULL`, [id, t])).rows[0];
    return {
      campaign: c, totals: { messages: total, pending: by.created + by.queued + by.submitted + by.accepted, ...by },
      deliveryRate: total ? +(by.delivered / total * 100).toFixed(1) : 0, failureRate: total ? +((by.failed + by.expired) / total * 100).toFixed(1) : 0,
      failureReasons: errors, medianDeliverySeconds: latency?.p50 === null || latency?.p50 === undefined ? null : Math.round(Number(latency.p50)),
      note: 'Delivered counts only include provider-confirmed delivery receipts.',
    };
  };
  app.get('/api/v1/sms/campaigns/:id/report', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'campaign_not_found' });
    const r = await reportFor(t, req.params.id); if (!r) return res.status(404).json({ error: 'campaign_not_found' });
    res.json(r);
  }));
  app.get('/api/v1/sms/campaigns/:id/report.csv', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'campaign_not_found' });
    const c = (await db.query('SELECT name FROM sms_campaigns WHERE id=$1 AND tenant_id=$2', [req.params.id, t])).rows[0];
    if (!c) return res.status(404).json({ error: 'campaign_not_found' });
    const rows = (await db.query(`SELECT phone_number,sender,status,body,provider_message_id,error_code,queued_at,submitted_at,delivered_at,failed_at FROM sms_messages WHERE campaign_id=$1 AND tenant_id=$2 ORDER BY created_at LIMIT 100000`, [req.params.id, t])).rows;
    const head = ['phone_number', 'sender', 'status', 'message', 'provider_message_id', 'error_code', 'queued_at', 'submitted_at', 'delivered_at', 'failed_at'];
    const lines = [head.join(','), ...rows.map(r => [r.phone_number, r.sender, r.status, r.body, r.provider_message_id, r.error_code, r.queued_at, r.submitted_at, r.delivered_at, r.failed_at].map(csvCell).join(','))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="campaign-${String(c.name).replace(/[^\w-]+/g, '-').slice(0, 40)}-report.csv"`);
    res.send('﻿' + lines.join('\r\n') + '\r\n');
  }));

  /* ============================ Birthday automation ============================ */
  app.get('/api/v1/sms/automations', authenticate, requirePermission('sms:read'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const autos = (await db.query(`SELECT a.*, s.sender, (SELECT count(*)::int FROM contacts c WHERE c.tenant_id=a.tenant_id AND c.date_of_birth IS NOT NULL AND c.consent_status<>'opted_out') AS contacts_with_birthday,
      (SELECT json_agg(r ORDER BY r.run_date DESC) FROM (SELECT run_date, recipients FROM sms_automation_runs WHERE automation_id=a.id ORDER BY run_date DESC LIMIT 7) r) AS recent_runs
      FROM sms_automations a JOIN sender_ids s ON s.id=a.sender_id_id WHERE a.tenant_id=$1 ORDER BY a.created_at`, [t])).rows;
    res.json({ automations: autos, timezoneNote: 'Send hours are in Ghana time (GMT).' });
  }));
  app.post('/api/v1/sms/automations', authenticate, requirePermission('sms:automations'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const { name, message, senderId } = req.body || {}; const sendHour = req.body?.sendHour ?? 8;
    if (typeof name !== 'string' || name.trim().length < 2 || name.length > 80 || typeof message !== 'string' || !message.trim() || message.length > 1600 || !Number.isInteger(sendHour) || sendHour < 0 || sendHour > 23)
      return res.status(400).json({ error: 'validation_error', message: 'Name, message and a send hour (0–23) are required.' });
    const sender = UUID.test(String(senderId)) ? (await db.query('SELECT * FROM sender_ids WHERE id=$1 AND tenant_id=$2', [senderId, t])).rows[0] : null;
    if (!sender) return res.status(404).json({ error: 'sender_id_not_found' });
    if (sender.status !== 'approved') return res.status(409).json({ error: 'sender_id_not_approved', message: 'Automations need an approved sender ID.' });
    try {
      const a = (await db.query(`INSERT INTO sms_automations(tenant_id,kind,name,message,sender_id_id,send_hour,include_opt_out_link,created_by) VALUES($1,'birthday',$2,$3,$4,$5,$6,$7) RETURNING *`, [t, name.trim(), message, sender.id, sendHour, Boolean(req.body?.includeOptOutLink), req.auth!.userId])).rows[0];
      await writeAudit(db, req.auth!.userId, t, 'sms.automation.create', 'sms_automation', a.id, req);
      res.status(201).json({ automation: a });
    } catch (e: any) { if (e.code === '23505') return res.status(409).json({ error: 'automation_exists', message: 'An automation with that name already exists.' }); throw e; }
  }));
  app.patch('/api/v1/sms/automations/:id', authenticate, requirePermission('sms:automations'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id) || typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'validation_error', message: 'enabled (true/false) is required.' });
    const r = await db.query(`UPDATE sms_automations SET enabled=$3, updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING *`, [req.params.id, t, req.body.enabled]);
    if (!r.rowCount) return res.status(404).json({ error: 'automation_not_found' });
    res.json({ automation: r.rows[0] });
  }));

  /* ============================ Developer API keys (portal) ============================ */
  app.get('/api/v1/developer/keys', authenticate, requirePermission('api_keys:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    res.json({ keys: (await db.query(`SELECT id,name,key_prefix,scopes,created_at,last_used_at,revoked_at FROM api_keys WHERE tenant_id=$1 ORDER BY created_at DESC`, [t])).rows, availableScopes: API_SCOPES });
  }));
  app.post('/api/v1/developer/keys', authenticate, requirePermission('api_keys:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    const { name, scopes } = req.body || {};
    if (typeof name !== 'string' || name.trim().length < 2 || name.length > 60 || !Array.isArray(scopes) || !scopes.length || !scopes.every((s: unknown) => typeof s === 'string' && API_SCOPES.includes(s)))
      return res.status(400).json({ error: 'validation_error', message: `Name and at least one scope (${API_SCOPES.join(', ')}) are required.` });
    if ((await db.query('SELECT count(*)::int n FROM api_keys WHERE tenant_id=$1 AND revoked_at IS NULL', [t])).rows[0].n >= 20) return res.status(409).json({ error: 'too_many_keys', message: 'Revoke an unused key first (maximum 20 active keys).' });
    const prefix = 'ucp_' + crypto.randomBytes(4).toString('hex');
    const key = `${prefix}_${crypto.randomBytes(24).toString('base64url')}`;
    const r = await db.query(`INSERT INTO api_keys(tenant_id,name,key_prefix,key_hash,scopes,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,name,key_prefix,scopes,created_at`, [t, name.trim(), prefix, sha256(key), Array.from(new Set(scopes)), req.auth!.userId]);
    await writeAudit(db, req.auth!.userId, t, 'developer.api_key.create', 'api_key', r.rows[0].id, req);
    res.status(201).json({ key: r.rows[0], secret: key, message: 'Copy this key now. It is shown once and stored only as a hash.' });
  }));
  app.delete('/api/v1/developer/keys/:id', authenticate, requirePermission('api_keys:manage'), asyncRoute(async (req, res) => {
    const t = tenantOf(req, res); if (!t) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'key_not_found' });
    const r = await db.query(`UPDATE api_keys SET revoked_at=now() WHERE id=$1 AND tenant_id=$2 AND revoked_at IS NULL RETURNING id`, [req.params.id, t]);
    if (!r.rowCount) return res.status(404).json({ error: 'key_not_found' });
    await writeAudit(db, req.auth!.userId, t, 'developer.api_key.revoke', 'api_key', req.params.id, req);
    res.json({ revoked: true });
  }));

  /* ============================ Developer API (API-key auth) ============================ */
  const apiKeyAuth = (scope: string): express.RequestHandler => (req, res, next) => {
    (async () => {
      const header = req.get('authorization') || '';
      const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!/^ucp_[0-9a-f]{8}_[A-Za-z0-9_-]{32}$/.test(key)) { res.status(401).json({ error: 'invalid_api_key', message: 'Send your API key as "Authorization: Bearer <key>".' }); return; }
      const id = (await db.query('SELECT * FROM api_key_identity($1)', [sha256(key)])).rows[0];
      if (!id) { res.status(401).json({ error: 'invalid_api_key', message: 'API key is invalid or revoked.' }); return; }
      if (!id.scopes.includes(scope)) { res.status(403).json({ error: 'insufficient_scope', message: `This key lacks the ${scope} scope.` }); return; }
      req.apiKey = { id: id.key_id, tenantId: id.tenant_id, scopes: id.scopes };
      runWithTenantContext({ tenantId: id.tenant_id, isPlatformOwner: false }, () => {
        db.query('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [id.key_id]).catch(() => {});
        next();
      });
    })().catch(next);
  };
  const approvedSender = async (t: string, sender: unknown) => typeof sender === 'string' && sender.length <= 11
    ? (await db.query(`SELECT * FROM sender_ids WHERE tenant_id=$1 AND sender=$2 AND status='approved'`, [t, sender])).rows[0] || null : null;

  app.get('/api/v1/dev/whoami', apiKeyAuth('sms:read'), asyncRoute(async (req, res) => {
    const t = (await db.query('SELECT id,display_name FROM tenants WHERE id=$1', [req.apiKey!.tenantId])).rows[0];
    res.json({ organisation: t, scopes: req.apiKey!.scopes });
  }));

  app.post('/api/v1/dev/sms/send', apiKeyAuth('sms:send'), asyncRoute(async (req, res) => {
    const t = req.apiKey!.tenantId; const b = req.body || {};
    const list = Array.isArray(b.to) ? b.to : [b.to];
    if (!list.length || list.length > 1000) return res.status(400).json({ error: 'validation_error', message: '"to" must be a phone number or a list of up to 1000 numbers.' });
    if (typeof b.message !== 'string' || !b.message.trim() || b.message.length > 1600) return res.status(400).json({ error: 'validation_error', message: '"message" (1–1600 characters) is required.' });
    const sender = await approvedSender(t, b.sender);
    if (!sender) return res.status(409).json({ error: 'sender_id_not_approved', message: '"sender" must be one of your approved sender IDs.' });
    const prov = await provider(); if (!prov) return res.status(409).json({ error: 'provider_unavailable' });
    const numbers = list.map(normalisePhone); const invalid = list.filter((_: unknown, i: number) => !numbers[i]);
    const unique = Array.from(new Set(numbers.filter(Boolean) as string[]));
    const optedOut = new Set((await db.query(`SELECT phone_number FROM contacts WHERE tenant_id=$1 AND consent_status='opted_out' AND phone_number=ANY($2::text[])`, [t, unique.flatMap(n => [n, n.slice(1)])])).rows.map(r => normalisePhone(r.phone_number)));
    const send = unique.filter(n => !optedOut.has(n));
    const ids: Array<{ to: string; messageId: string }> = [];
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      for (const n of send) {
        const r = await client.query(`INSERT INTO sms_messages(tenant_id,provider_id,phone_number,sender,body,status,queued_at,origin,api_key_id) VALUES($1,$2,$3,$4,$5,'queued',now(),'api',$6) RETURNING id`, [t, prov.id, n, sender.sender, b.message, req.apiKey!.id]);
        ids.push({ to: n, messageId: r.rows[0].id });
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    res.status(202).json({ queued: ids.length, messages: ids, rejected: { invalid: invalid.map(String), optedOut: unique.filter(n => optedOut.has(n)) }, segments: smsSegments(b.message).segments, note: 'Queued for the provider. Poll GET /api/v1/dev/sms/messages/{id} for delivery status.' });
  }));

  app.get('/api/v1/dev/sms/messages/:id', apiKeyAuth('sms:read'), asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'message_not_found' });
    const r = (await db.query(`SELECT id,phone_number AS to,sender,status,error_code,queued_at,submitted_at,delivered_at,failed_at FROM sms_messages WHERE id=$1 AND tenant_id=$2`, [req.params.id, req.apiKey!.tenantId])).rows[0];
    if (!r) return res.status(404).json({ error: 'message_not_found' });
    res.json({ message: r });
  }));

  app.post('/api/v1/dev/otp/send', apiKeyAuth('otp:send'), asyncRoute(async (req, res) => {
    const t = req.apiKey!.tenantId; const b = req.body || {};
    const phone = normalisePhone(b.phone);
    if (!phone) return res.status(400).json({ error: 'validation_error', message: '"phone" must be a valid phone number.' });
    const length = b.length ?? 6, ttl = b.expiresInSeconds ?? 300;
    if (!Number.isInteger(length) || length < 4 || length > 8 || !Number.isInteger(ttl) || ttl < 60 || ttl > 900) return res.status(400).json({ error: 'validation_error', message: 'length must be 4–8 and expiresInSeconds 60–900.' });
    const purpose = typeof b.purpose === 'string' && /^[a-z0-9_-]{2,40}$/i.test(b.purpose) ? b.purpose : 'verification';
    const template = typeof b.message === 'string' && b.message.includes('{code}') && b.message.length <= 300 ? b.message : 'Your verification code is {code}. It expires in {minutes} minutes. Never share it.';
    const sender = await approvedSender(t, b.sender);
    if (!sender) return res.status(409).json({ error: 'sender_id_not_approved', message: '"sender" must be one of your approved sender IDs.' });
    if (await bucket('otp-phone', `${t}:${phone}`, 10 * 60_000) > 3) return res.status(429).json({ error: 'rate_limited', message: 'Too many codes for this number. Try again in a few minutes.' });
    if (await bucket('otp-key', req.apiKey!.id, 60_000) > 120) return res.status(429).json({ error: 'rate_limited', message: 'OTP rate limit for this API key exceeded.' });
    const prov = await provider(); const adapter = prov ? adapters[prov.adapter_type] : undefined;
    if (!prov || !adapter) return res.status(409).json({ error: 'provider_unavailable' });
    const code = String(crypto.randomInt(0, 10 ** length)).padStart(length, '0');
    const otpId = crypto.randomUUID();
    const fill = (c: string) => template.replace(/\{code\}/g, c).replace(/\{minutes\}/g, String(Math.round(ttl / 60)));
    // The real code exists only in memory and in the provider request; the stored copy is masked.
    const result = await adapter.submit({ to: phone, sender: sender.sender, text: fill(code) }).catch(() => ({ status: 'failed' as const, errorCode: 'provider_error' }));
    const msg = await db.query(`INSERT INTO sms_messages(tenant_id,provider_id,phone_number,sender,body,status,provider_message_id,error_code,queued_at,submitted_at,failed_at,origin,api_key_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,now(),CASE WHEN $6='accepted' THEN now() END,CASE WHEN $6='failed' THEN now() END,'otp',$9) RETURNING id`,
      [t, prov.id, phone, sender.sender, fill('•'.repeat(length)), result.status, (result as any).providerMessageId || null, (result as any).errorCode || null, req.apiKey!.id]);
    await db.query(`INSERT INTO otp_requests(id,tenant_id,api_key_id,phone_number,purpose,code_hash,expires_at,message_id) VALUES($1,$2,$3,$4,$5,$6,now() + make_interval(secs => $7),$8)`,
      [otpId, t, req.apiKey!.id, phone, purpose, crypto.createHmac('sha256', otpKey()).update(`${otpId}:${code}`).digest('hex'), ttl, msg.rows[0].id]);
    if (result.status !== 'accepted') return res.status(502).json({ error: 'provider_rejected', otpId, message: 'The SMS provider did not accept the message.' });
    res.status(201).json({ otpId, phone: maskPhone(phone), expiresInSeconds: ttl, status: 'sent' });
  }));

  app.post('/api/v1/dev/otp/verify', apiKeyAuth('otp:verify'), asyncRoute(async (req, res) => {
    const t = req.apiKey!.tenantId; const { otpId, code } = req.body || {};
    if (typeof otpId !== 'string' || !UUID.test(otpId) || typeof code !== 'string' || !/^\d{4,8}$/.test(code)) return res.status(400).json({ error: 'validation_error', message: 'otpId and a numeric code are required.' });
    const r = (await db.query(`UPDATE otp_requests SET attempts=attempts+1 WHERE id=$1 AND tenant_id=$2 AND verified_at IS NULL AND expires_at>now() AND attempts<max_attempts RETURNING code_hash, attempts, max_attempts`, [otpId, t])).rows[0];
    if (!r) return res.status(400).json({ verified: false, reason: 'expired_used_or_locked', message: 'This code has expired, was already used, or had too many attempts. Request a new one.' });
    const expected = Buffer.from(r.code_hash, 'hex'); const actual = crypto.createHmac('sha256', otpKey()).update(`${otpId}:${code}`).digest();
    if (!crypto.timingSafeEqual(expected, actual)) return res.status(400).json({ verified: false, reason: 'incorrect_code', attemptsRemaining: Math.max(0, r.max_attempts - r.attempts) });
    const done = await db.query(`UPDATE otp_requests SET verified_at=now() WHERE id=$1 AND tenant_id=$2 AND verified_at IS NULL`, [otpId, t]);
    if (!done.rowCount) return res.status(400).json({ verified: false, reason: 'expired_used_or_locked' });
    res.json({ verified: true });
  }));

  /* ============================ Public unsubscribe ============================ */
  app.post('/api/v1/public/unsubscribe', asyncRoute(async (req, res) => {
    const contactId = verifyOptOutToken(req.body?.token);
    if (!contactId) return res.status(400).json({ error: 'invalid_link', message: 'This unsubscribe link is not valid.' });
    if (await bucket('unsubscribe', String(req.ip), 60_000) > 30) return res.status(429).json({ error: 'rate_limited' });
    const r = (await db.query('SELECT * FROM unsubscribe_contact($1)', [contactId])).rows[0];
    if (!r) return res.status(404).json({ error: 'not_found', message: 'This contact no longer exists.' });
    res.json({ unsubscribed: true, phone: r.phone_masked, organisation: r.organisation });
  }));
}
