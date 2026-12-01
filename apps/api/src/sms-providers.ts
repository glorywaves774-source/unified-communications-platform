import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { SmsAdapter, SubmitResult } from './messaging.js';
import { runWithTenantContext } from './tenant-context.js';

/**
 * Real SMS providers for Ghana.
 *
 *   Arkesel  ARKESEL_API_KEY (+ ARKESEL_SANDBOX=true to test without sending)
 *            Delivery reports: Arkesel calls our callback_url with ?sms_id=&status=. It cannot sign them,
 *            so the address carries a secret token derived from PROVIDER_WEBHOOK_SECRET.
 *   Hubtel   HUBTEL_SMS_CLIENT_ID + HUBTEL_SMS_CLIENT_SECRET (Basic auth)
 *            Delivery reports: Hubtel documents no callback, so the platform asks for each message's status.
 *
 * An adapter is registered only when its credentials are present. Credentials are never stored in the
 * database, logged or copied into provider_response.
 */

type HttpResult = { status: number; body: any };
export type Http = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<HttpResult>;

const realHttp: Http = async (url, init) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  return { status: r.status, body };
};
let http: Http = realHttp;
/** Tests replace the network with a fake. Pass nothing to restore the real one. */
export function setProviderHttpForTests(fake?: Http) { http = fake || realHttp; }
export const providerHttp: Http = (url, init) => http(url, init);

const digits = (phone: string) => phone.replace(/\D/g, '');
const short = (v: unknown) => String(v ?? '').slice(0, 200);

/* ------------------------------------------------------------------ *
 * Delivery-report address                                              *
 * ------------------------------------------------------------------ */
/** Secret token for a provider's delivery-report address, or null when PROVIDER_WEBHOOK_SECRET is not set. */
export function receiptToken(provider: string): string | null {
  const secret = process.env.PROVIDER_WEBHOOK_SECRET || '';
  if (secret.length < 24) return null;
  return crypto.createHmac('sha256', secret).update('sms-receipts:' + provider).digest('base64url').slice(0, 32);
}
/** The https address a provider should call with delivery reports (undefined when it cannot be reached). */
export function receiptUrl(provider: string): string | undefined {
  const base = (process.env.APP_BASE_URL || '').replace(/\/+$/, '');
  const token = receiptToken(provider);
  if (!token || !/^https:\/\//.test(base)) return undefined;
  return `${base}/api/v1/webhooks/sms/${provider}?token=${token}`;
}
/** Constant-time check of a delivery-report token or the shared webhook secret. */
export function receiptAuthorised(provider: string, token: string | undefined, headerSecret: string | undefined): boolean {
  const same = (a: string, b: string) => { const x = crypto.createHash('sha256').update(a).digest(); const y = crypto.createHash('sha256').update(b).digest(); return crypto.timingSafeEqual(x, y); };
  const expected = receiptToken(provider);
  if (expected && token && same(token, expected)) return true;
  const shared = process.env.PROVIDER_WEBHOOK_SECRET || '';
  return shared.length >= 24 && !!headerSecret && same(headerSecret, shared);
}

/* ------------------------------------------------------------------ *
 * Arkesel                                                              *
 * ------------------------------------------------------------------ */
export function arkeselAdapter(apiKey: string, options: { sandbox?: boolean } = {}): SmsAdapter {
  return {
    async submit({ to, sender, text }): Promise<SubmitResult> {
      const payload: Record<string, unknown> = { sender: sender.slice(0, 11), message: text, recipients: [digits(to)] };
      const callback = receiptUrl('arkesel');
      if (callback) payload.callback_url = callback;
      if (options.sandbox) payload.sandbox = true;
      const r = await providerHttp('https://sms.arkesel.com/api/v2/sms/send', {
        method: 'POST', headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload),
      });
      const ok = r.status >= 200 && r.status < 300 && String(r.body?.status || '').toLowerCase() === 'success';
      const id = ok && Array.isArray(r.body?.data) ? short(r.body.data[0]?.id) : '';
      if (ok && id) return { status: 'accepted', providerMessageId: id, raw: { provider: 'arkesel', sandbox: Boolean(options.sandbox) } };
      return { status: 'failed', errorCode: providerError(r.status, r.body?.message), raw: { provider: 'arkesel', http: r.status, message: short(r.body?.message) } };
    },
  };
}
/** Arkesel delivery statuses → platform statuses (null = not final yet). */
export function arkeselStatus(value: unknown): 'accepted' | 'delivered' | 'failed' | 'expired' | null {
  const s = String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (s === 'DELIVERED') return 'delivered';
  if (s === 'EXPIRED') return 'expired';
  if (['NOT_DELIVERED', 'UNDELIVERED', 'FAILED', 'REJECTED', 'PROHIBITED', 'ERROR'].includes(s)) return 'failed';
  if (['SUBMITTED', 'QUEUED', 'SENT', 'ACCEPTED', 'PENDING', 'SCHEDULED'].includes(s)) return 'accepted';
  return null;
}

/* ------------------------------------------------------------------ *
 * Hubtel                                                               *
 * ------------------------------------------------------------------ */
const HUBTEL_BASE = 'https://sms.hubtel.com/v1/messages';
const hubtelAuth = (id: string, secret: string) => 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64');

export function hubtelAdapter(clientId: string, clientSecret: string): SmsAdapter {
  const auth = hubtelAuth(clientId, clientSecret);
  return {
    async submit({ to, sender, text }): Promise<SubmitResult> {
      const r = await providerHttp(`${HUBTEL_BASE}/send`, {
        method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ From: sender.slice(0, 11), To: digits(to), Content: text }),
      });
      const b = r.body || {};
      const code = Number(b.status ?? b.Status ?? b.data?.status);
      const id = short(b.messageId ?? b.MessageId ?? b.data?.messageId);
      if (r.status >= 200 && r.status < 300 && code === 0 && id) return { status: 'accepted', providerMessageId: id, raw: { provider: 'hubtel', networkId: short(b.networkId ?? b.NetworkId) } };
      return { status: 'failed', errorCode: providerError(r.status, b.statusDescription ?? b.message, code), raw: { provider: 'hubtel', http: r.status, status: Number.isFinite(code) ? code : null, message: short(b.statusDescription ?? b.message) } };
    },
  };
}
/** Hubtel delivery statuses (from the telco delivery receipt) → platform statuses (null = not final yet). */
export function hubtelStatus(value: unknown): 'accepted' | 'delivered' | 'failed' | 'expired' | null {
  const s = String(value || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'delivered' || s === 'delivrd') return 'delivered';
  if (s.includes('expired')) return 'expired';
  if (['undeliver', 'fail', 'error', 'reject', 'nack', 'blacklist', 'unrout'].some(w => s.includes(w))) return 'failed';
  if (['sent', 'pending', 'submitted', 'accepted', 'queued', 'scheduled'].some(w => s.includes(w))) return 'accepted';
  return null;
}
async function hubtelLookup(messageId: string): Promise<string | null> {
  const id = process.env.HUBTEL_SMS_CLIENT_ID, secret = process.env.HUBTEL_SMS_CLIENT_SECRET;
  if (!id || !secret) return null;
  const r = await providerHttp(`${HUBTEL_BASE}/${encodeURIComponent(messageId)}`, { method: 'GET', headers: { Authorization: hubtelAuth(id, secret), Accept: 'application/json' } });
  if (r.status < 200 || r.status >= 300) return null;
  const b = r.body || {};
  const v = b.data?.status ?? b.data?.Status ?? b.status ?? b.Status ?? b.data?.deliveryStatus ?? b.deliveryStatus;
  return typeof v === 'string' ? v : null;
}

function providerError(http: number, message: unknown, code?: number): string {
  const m = String(message || '').toLowerCase();
  if (http === 401 || http === 403 || code === 401) return 'provider_auth_failed';
  if (http === 402 || code === 12 || m.includes('balance') || m.includes('credit') || m.includes('fund')) return 'provider_insufficient_balance';
  if (code === 1 || m.includes('destination') || m.includes('recipient') || m.includes('invalid number')) return 'invalid_recipient';
  if (code === 2 || m.includes('sender')) return 'sender_not_allowed';
  if (http >= 500) return 'provider_unavailable';
  return 'provider_rejected';
}

/* ------------------------------------------------------------------ *
 * Registration and receipts                                            *
 * ------------------------------------------------------------------ */
/** Registers the adapters whose credentials are present. Returns the codes that are usable. */
export function configureSmsAdapters(into: Record<string, SmsAdapter>, env: NodeJS.ProcessEnv = process.env): string[] {
  delete into.arkesel; delete into.hubtel;
  if (env.ARKESEL_API_KEY) into.arkesel = arkeselAdapter(env.ARKESEL_API_KEY, { sandbox: env.ARKESEL_SANDBOX === 'true' });
  if (env.HUBTEL_SMS_CLIENT_ID && env.HUBTEL_SMS_CLIENT_SECRET) into.hubtel = hubtelAdapter(env.HUBTEL_SMS_CLIENT_ID, env.HUBTEL_SMS_CLIENT_SECRET);
  return Object.keys(into);
}

type FinalState = 'accepted' | 'delivered' | 'failed' | 'expired';
const FINAL = new Set(['delivered', 'failed', 'expired']);
const asPlatform = <T>(fn: () => Promise<T>) => runWithTenantContext({ tenantId: null, isPlatformOwner: true }, fn);

/**
 * Records a provider delivery report. A message that already has a final status keeps it (reports can arrive
 * twice or out of order); every report is still kept in sms_delivery_receipts.
 */
export function applyDeliveryReceipt(db: Pool, providerCode: string, providerMessageId: string, status: FinalState, errorCode: string | null, raw: Record<string, unknown>) {
  return asPlatform(async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const provider = (await client.query(`SELECT id FROM sms_providers WHERE code=$1`, [providerCode])).rows[0];
      if (!provider) { await client.query('ROLLBACK'); return 'unknown_provider' as const; }
      const msg = (await client.query(`SELECT id, status, campaign_id FROM sms_messages WHERE provider_id=$1 AND provider_message_id=$2 FOR UPDATE`, [provider.id, providerMessageId])).rows[0];
      if (!msg) { await client.query('ROLLBACK'); return 'unknown_message' as const; }
      await client.query(`INSERT INTO sms_delivery_receipts(message_id,provider_id,provider_message_id,status,error_code,raw_payload) VALUES($1,$2,$3,$4,$5,$6)`,
        [msg.id, provider.id, providerMessageId, status, errorCode, raw]);
      let changed = false;
      if (!FINAL.has(msg.status) && msg.status !== status) {
        const timeField = status === 'delivered' ? 'delivered_at' : status === 'failed' || status === 'expired' ? 'failed_at' : null;
        await client.query(`UPDATE sms_messages SET status=$1, provider_status=$1, error_code=COALESCE($2,error_code), updated_at=now()${timeField ? `, ${timeField}=now()` : ''} WHERE id=$3`, [status, errorCode, msg.id]);
        changed = true;
        if (msg.campaign_id) await client.query(`UPDATE sms_campaigns c SET
            status=CASE WHEN NOT EXISTS(SELECT 1 FROM sms_messages m WHERE m.campaign_id=c.id AND m.status IN ('queued','submitted','accepted')) THEN 'completed' ELSE c.status END,
            completed_at=CASE WHEN NOT EXISTS(SELECT 1 FROM sms_messages m WHERE m.campaign_id=c.id AND m.status IN ('queued','submitted','accepted')) THEN now() ELSE c.completed_at END,
            updated_at=now() WHERE c.id=$1`, [msg.campaign_id]);
      }
      await client.query('COMMIT');
      return changed ? 'recorded' as const : 'unchanged' as const;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  });
}

/** Asks Hubtel for the status of recently sent messages that have no final status yet. */
export function runHubtelReceiptsOnce(db: Pool, limit = 50) {
  if (!process.env.HUBTEL_SMS_CLIENT_ID || !process.env.HUBTEL_SMS_CLIENT_SECRET) return Promise.resolve({ checked: 0, updated: 0 });
  return asPlatform(async () => {
    const client = await db.connect();
    let due: Array<{ id: string; provider_message_id: string }>;
    try {
      await client.query('BEGIN');
      due = (await client.query(`SELECT m.id, m.provider_message_id FROM sms_messages m JOIN sms_providers p ON p.id=m.provider_id
          WHERE p.adapter_type='hubtel' AND m.status='accepted' AND m.provider_message_id IS NOT NULL
            AND m.submitted_at < now() - interval '1 minute' AND m.submitted_at > now() - interval '72 hours'
            AND (m.receipt_checked_at IS NULL OR m.receipt_checked_at < now() - interval '5 minutes')
          ORDER BY m.receipt_checked_at NULLS FIRST, m.submitted_at LIMIT $1 FOR UPDATE OF m SKIP LOCKED`, [limit])).rows;
      if (due.length) await client.query(`UPDATE sms_messages SET receipt_checked_at=now() WHERE id = ANY($1::uuid[])`, [due.map(d => d.id)]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    let updated = 0;
    for (const m of due) {
      const reported = await hubtelLookup(m.provider_message_id).catch(() => null);
      const status = hubtelStatus(reported);
      if (status && status !== 'accepted') {
        const r = await applyDeliveryReceipt(db, 'hubtel', m.provider_message_id, status, status === 'delivered' ? null : `hubtel_${String(reported).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)}`, { provider: 'hubtel', status: reported, via: 'status_lookup' });
        if (r === 'recorded') updated++;
      }
    }
    return { checked: due.length, updated };
  });
}
