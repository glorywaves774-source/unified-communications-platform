import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { installTenantRlsContext, runWithTenantContext } from './tenant-context.js';
import { appBaseUrl } from './email.js';
import { runNumberRenewalsOnce } from './numbers.js';
import { configureSmsAdapters, runHubtelReceiptsOnce } from './sms-providers.js';

/* ------------------------------------------------------------------ *
 * Phone numbers                                                        *
 * ------------------------------------------------------------------ */
/** Normalises Ghanaian local numbers (0XXXXXXXXX) and international input to +E.164. */
export function normalisePhone(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  let s = String(raw).replace(/[\s\-().]/g, '');
  if (/^0\d{9}$/.test(s)) s = '+233' + s.slice(1);
  else if (/^233\d{9}$/.test(s)) s = '+' + s;
  else if (/^00\d{8,15}$/.test(s)) s = '+' + s.slice(2);
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}
export const maskPhone = (p: string) => p.length > 7 ? p.slice(0, 4) + '*'.repeat(p.length - 7) + p.slice(-3) : '***';

/* ------------------------------------------------------------------ *
 * SMS length: GSM-7 vs Unicode (UCS-2) segments                        *
 * ------------------------------------------------------------------ */
const GSM7 = new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
const GSM7_EXT = new Set(Array.from('^{}\\[~]|€'));
export function smsSegments(text: string): { encoding: 'GSM-7' | 'UCS-2'; units: number; segments: number; perSegment: number } {
  const chars = Array.from(text);
  const gsm = chars.every(c => GSM7.has(c) || GSM7_EXT.has(c));
  if (gsm) {
    const units = chars.reduce((n, c) => n + (GSM7_EXT.has(c) ? 2 : 1), 0);
    return { encoding: 'GSM-7', units, perSegment: units <= 160 ? 160 : 153, segments: units === 0 ? 0 : units <= 160 ? 1 : Math.ceil(units / 153) };
  }
  const units = chars.reduce((n, c) => n + (c.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return { encoding: 'UCS-2', units, perSegment: units <= 70 ? 70 : 67, segments: units === 0 ? 0 : units <= 70 ? 1 : Math.ceil(units / 67) };
}

/* ------------------------------------------------------------------ *
 * Personalisation (merge fields)                                       *
 * ------------------------------------------------------------------ */
export interface MergeContact { phone_number: string; full_name?: string | null; first_name?: string | null; last_name?: string | null; custom_fields?: Record<string, unknown> | null }
export const MERGE_FIELDS = ['first_name', 'last_name', 'full_name', 'phone', 'custom.<field>'];
/** Replaces {first_name}, {last_name}, {full_name}/{name}, {phone}, {custom.x}; unknown fields become empty. */
export function renderMessage(template: string, c: MergeContact): string {
  const first = c.first_name || (c.full_name || '').trim().split(/\s+/)[0] || '';
  const last = c.last_name || ((c.full_name || '').trim().split(/\s+/).slice(1).join(' ')) || '';
  const full = c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ');
  return template.replace(/\{\s*([a-zA-Z_][\w.]*)\s*\}/g, (_m, key: string) => {
    const k = key.toLowerCase();
    if (k === 'first_name' || k === 'firstname') return first;
    if (k === 'last_name' || k === 'lastname') return last;
    if (k === 'full_name' || k === 'name' || k === 'fullname') return full || '';
    if (k === 'phone') return c.phone_number;
    if (k.startsWith('custom.')) { const v = (c.custom_fields || {})[key.slice(7)]; return v === undefined || v === null ? '' : String(v); }
    return '';
  });
}
export const templateVariables = (body: string) => Array.from(new Set(Array.from(body.matchAll(/\{\s*([a-zA-Z_][\w.]*)\s*\}/g)).map(m => m[1])));

/* ------------------------------------------------------------------ *
 * Signed unsubscribe links                                             *
 * ------------------------------------------------------------------ */
const linkKey = () => crypto.createHash('sha256').update('ucp-optout:' + (process.env.JWT_SECRET || 'development-only-change-this-secret-before-deploying-ucp')).digest();
export function optOutToken(contactId: string): string {
  const id = Buffer.from(contactId.replace(/-/g, ''), 'hex');
  const sig = crypto.createHmac('sha256', linkKey()).update(id).digest().subarray(0, 10);
  return `${id.toString('base64url')}.${sig.toString('base64url')}`;
}
export function verifyOptOutToken(token: unknown): string | null {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{14}$/.test(token)) return null;
  const [idPart, sigPart] = token.split('.');
  const id = Buffer.from(idPart, 'base64url'); const sig = Buffer.from(sigPart, 'base64url');
  const expected = crypto.createHmac('sha256', linkKey()).update(id).digest().subarray(0, 10);
  if (id.length !== 16 || sig.length !== 10 || !crypto.timingSafeEqual(sig, expected)) return null;
  const h = id.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const optOutLine = (contactId: string) => `\nOpt out: ${appBaseUrl()}/u/${optOutToken(contactId)}`;

/* ------------------------------------------------------------------ *
 * Provider adapters                                                    *
 * ------------------------------------------------------------------ */
export interface SubmitResult { status: 'accepted' | 'failed'; providerMessageId?: string; errorCode?: string; raw?: Record<string, unknown> }
export interface SmsAdapter { submit(input: { to: string; sender: string; text: string }): Promise<SubmitResult> }
/** Test/development outbox of the mock adapter (never used in production). */
export const mockOutbox: Array<{ to: string; sender: string; text: string; providerMessageId: string; at: Date }> = [];
const mockAdapter: SmsAdapter = {
  async submit({ to, sender, text }) {
    const providerMessageId = `MOCK-${crypto.randomUUID().slice(0, 18).toUpperCase()}`;
    if (process.env.NODE_ENV !== 'production') { mockOutbox.push({ to, sender, text, providerMessageId, at: new Date() }); if (mockOutbox.length > 500) mockOutbox.shift(); }
    return { status: 'accepted', providerMessageId, raw: { provider: 'mock', accepted: true } };
  },
};
/** Real providers (Arkesel, Hubtel) are registered here when their credentials are set; see sms-providers.ts. */
export const adapters: Record<string, SmsAdapter> = { mock: mockAdapter };
configureSmsAdapters(adapters);
/** Re-reads provider credentials (tests change the environment). */
export const reconfigureSmsAdapters = () => configureSmsAdapters(adapters);

/* ------------------------------------------------------------------ *
 * Campaign queueing (shared by "send now", the scheduler and automations) *
 * ------------------------------------------------------------------ */
export async function queueCampaignMessages(client: PoolClient, campaign: { id: string; tenant_id: string; message: string; provider_id: string; sender: string; include_opt_out_link: boolean }) {
  const recipients = (await client.query(
    `SELECT r.contact_id, r.phone_number, c.consent_status, c.full_name, c.first_name, c.last_name, c.custom_fields
       FROM sms_campaign_recipients r LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.campaign_id = $1`, [campaign.id])).rows;
  let queued = 0, skipped = 0;
  for (const r of recipients) {
    if (r.consent_status === 'opted_out') { skipped++; continue; }
    let body = renderMessage(campaign.message, r);
    if (campaign.include_opt_out_link && r.contact_id) body += optOutLine(r.contact_id);
    await client.query(`INSERT INTO sms_messages(tenant_id,campaign_id,provider_id,contact_id,phone_number,sender,body,status,queued_at,origin)
      VALUES($1,$2,$3,$4,$5,$6,$7,'queued',now(),'campaign')`, [campaign.tenant_id, campaign.id, campaign.provider_id, r.contact_id, r.phone_number, campaign.sender, body]);
    queued++;
  }
  return { queued, skipped, total: recipients.length };
}

export function nextRun(from: Date, recurrence: string, now = new Date()): Date | null {
  if (recurrence === 'none') return null;
  const step = (d: Date) => {
    const n = new Date(d);
    if (recurrence === 'daily') n.setUTCDate(n.getUTCDate() + 1);
    else if (recurrence === 'weekly') n.setUTCDate(n.getUTCDate() + 7);
    else if (recurrence === 'biweekly') n.setUTCDate(n.getUTCDate() + 14);
    else if (recurrence === 'monthly') {
      const day = d.getUTCDate(); n.setUTCDate(1); n.setUTCMonth(n.getUTCMonth() + 1);
      n.setUTCDate(Math.min(day, new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0)).getUTCDate()));
    }
    return n;
  };
  let n = step(from);
  for (let i = 0; i < 1000 && n <= now; i++) n = step(n); // skip missed runs instead of sending a burst
  return n;
}

const asPlatform = <T>(fn: () => Promise<T>) => runWithTenantContext({ tenantId: null, isPlatformOwner: true }, fn);
const prepare = (db: Pool) => installTenantRlsContext(db); // idempotent; workers may receive a fresh pool

/** Queues every scheduled campaign that is due. Safe with several replicas (SKIP LOCKED). */
export function runSchedulerOnce(db: Pool, now = new Date()) {
  prepare(db);
  return asPlatform(async () => {
    const client = await db.connect(); let campaigns = 0, messages = 0;
    try {
      await client.query('BEGIN');
      const due = (await client.query(`SELECT c.*, s.sender, s.status AS sender_status FROM sms_campaigns c JOIN sender_ids s ON s.id = c.sender_id_id
        WHERE c.status = 'scheduled' AND c.scheduled_at <= $1 ORDER BY c.scheduled_at LIMIT 20 FOR UPDATE OF c SKIP LOCKED`, [now])).rows;
      for (const c of due) {
        if (c.sender_status !== 'approved') { await client.query(`UPDATE sms_campaigns SET status='failed', updated_at=now() WHERE id=$1`, [c.id]); continue; }
        const r = await queueCampaignMessages(client, c);
        messages += r.queued; campaigns++;
        const next = nextRun(new Date(c.scheduled_at), c.recurrence, now);
        if (next) await client.query(`UPDATE sms_campaigns SET scheduled_at=$2, last_run_at=now(), run_count=run_count+1, started_at=COALESCE(started_at,now()), updated_at=now() WHERE id=$1`, [c.id, next]);
        else await client.query(`UPDATE sms_campaigns SET status='queued', last_run_at=now(), run_count=run_count+1, started_at=COALESCE(started_at,now()), updated_at=now() WHERE id=$1`, [c.id]);
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    return { campaigns, messages };
  });
}

/** Hands queued messages to their provider adapter. Never marks anything delivered. */
export function runDispatchOnce(db: Pool, limit = 200) {
  prepare(db);
  return asPlatform(async () => {
    const client = await db.connect(); let accepted = 0, failed = 0, waiting = 0;
    try {
      await client.query('BEGIN');
      const rows = (await client.query(`SELECT m.id, m.phone_number, m.sender, m.body, p.adapter_type FROM sms_messages m JOIN sms_providers p ON p.id = m.provider_id
        WHERE m.status = 'queued' ORDER BY m.created_at LIMIT $1 FOR UPDATE OF m SKIP LOCKED`, [limit])).rows;
      for (const m of rows) {
        const adapter = adapters[m.adapter_type];
        if (!adapter) { waiting++; continue; }
        let result: SubmitResult;
        try { result = await adapter.submit({ to: m.phone_number, sender: m.sender, text: m.body }); }
        catch (e) { result = { status: 'failed', errorCode: 'provider_error', raw: { message: String((e as Error).message).slice(0, 200) } }; }
        if (result.status === 'accepted') {
          await client.query(`UPDATE sms_messages SET status='accepted', provider_message_id=$2, provider_status='accepted', provider_response=$3, submitted_at=now(), updated_at=now() WHERE id=$1`, [m.id, result.providerMessageId, result.raw || {}]);
          accepted++;
        } else {
          await client.query(`UPDATE sms_messages SET status='failed', error_code=$2, provider_response=$3, failed_at=now(), updated_at=now() WHERE id=$1`, [m.id, result.errorCode || 'rejected', result.raw || {}]);
          failed++;
        }
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    return { accepted, failed, waiting };
  });
}

/** Sends today's birthday greetings once per automation per day (Ghana time = UTC). */
export function runBirthdaysOnce(db: Pool, now = new Date()) {
  prepare(db);
  return asPlatform(async () => {
    const today = now.toISOString().slice(0, 10);
    const month = now.getUTCMonth() + 1, day = now.getUTCDate();
    const leapCatchUp = month === 2 && day === 28 && new Date(Date.UTC(now.getUTCFullYear(), 1, 29)).getUTCMonth() !== 1; // 29 Feb birthdays on 28 Feb in non-leap years
    const autos = (await db.query(`SELECT a.*, s.sender, s.status AS sender_status FROM sms_automations a JOIN sender_ids s ON s.id=a.sender_id_id
      WHERE a.kind='birthday' AND a.enabled AND a.send_hour <= $1`, [now.getUTCHours()])).rows;
    let runs = 0, messages = 0;
    for (const a of autos) {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const claimed = await client.query(`INSERT INTO sms_automation_runs(automation_id,tenant_id,run_date) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING automation_id`, [a.id, a.tenant_id, today]);
        if (!claimed.rowCount) { await client.query('ROLLBACK'); continue; }
        runs++;
        const contacts = a.sender_status !== 'approved' ? [] : (await client.query(`SELECT id, phone_number FROM contacts WHERE tenant_id=$1 AND date_of_birth IS NOT NULL AND consent_status<>'opted_out'
            AND ((extract(month FROM date_of_birth)=$2 AND extract(day FROM date_of_birth)=$3) OR ($4 AND extract(month FROM date_of_birth)=2 AND extract(day FROM date_of_birth)=29))`, [a.tenant_id, month, day, leapCatchUp])).rows;
        if (contacts.length) {
          const provider = (await client.query(`SELECT id FROM sms_providers WHERE code=$1`, [process.env.SMS_DEFAULT_PROVIDER || 'mock'])).rows[0];
          const campaign = (await client.query(`INSERT INTO sms_campaigns(tenant_id,name,message,sender_id_id,provider_id,status,total_recipients,include_opt_out_link,created_by,started_at,last_run_at,run_count)
            VALUES($1,$2,$3,$4,$5,'queued',$6,$7,$8,now(),now(),1) RETURNING *`, [a.tenant_id, `${a.name} – ${today}`, a.message, a.sender_id_id, provider.id, contacts.length, a.include_opt_out_link, a.created_by])).rows[0];
          for (const c of contacts) await client.query(`INSERT INTO sms_campaign_recipients(campaign_id,contact_id,phone_number) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [campaign.id, c.id, c.phone_number]);
          const q = await queueCampaignMessages(client, { ...campaign, sender: a.sender });
          messages += q.queued;
          await client.query(`UPDATE sms_automation_runs SET campaign_id=$3, recipients=$4 WHERE automation_id=$1 AND run_date=$2`, [a.id, today, campaign.id, q.queued]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    }
    return { runs, messages };
  });
}

/** Starts background workers in the API process (not in tests). */
export function startMessagingWorkers(db: Pool) {
  // A run that is still going (for example a slow SMS provider) is never started again on top of itself.
  const busy = new Set<string>();
  const safe = (name: string, fn: () => Promise<unknown>) => async () => {
    if (busy.has(name)) return;
    busy.add(name);
    try { await fn(); } catch (e) { console.error(`[worker:${name}]`, (e as Error).message); } finally { busy.delete(name); }
  };
  const timers = [
    setInterval(safe('scheduler', () => runSchedulerOnce(db)), 30_000),
    setInterval(safe('dispatch', () => runDispatchOnce(db)), 10_000),
    setInterval(safe('birthdays', () => runBirthdaysOnce(db)), 5 * 60_000),
    setInterval(safe('number-renewals', () => runNumberRenewalsOnce(db)), 60 * 60_000),
    setInterval(safe('hubtel-receipts', () => runHubtelReceiptsOnce(db)), 2 * 60_000),
  ];
  for (const t of timers) t.unref();
  console.log(`[workers] messaging scheduler, dispatcher, birthday automation, number renewals, and delivery-status checks started (SMS providers: ${Object.keys(adapters).join(', ')})`);
  return () => timers.forEach(clearInterval);
}
