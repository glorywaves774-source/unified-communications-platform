import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { renderMessage } from './messaging.js';
import { configureCollectAdapters, paystackOutcome, paystackVerify } from './paystack.js';
import { installTenantRlsContext, runWithTenantContext } from './tenant-context.js';

/* ------------------------------------------------------------------ *
 * Ghana mobile networks                                                *
 * ------------------------------------------------------------------ */
const PREFIXES: Record<string, 'mtn' | 'telecel' | 'airteltigo'> = {
  '24': 'mtn', '25': 'mtn', '53': 'mtn', '54': 'mtn', '55': 'mtn', '59': 'mtn',
  '20': 'telecel', '50': 'telecel',
  '26': 'airteltigo', '27': 'airteltigo', '56': 'airteltigo', '57': 'airteltigo',
};
export const NETWORKS = ['mtn', 'telecel', 'airteltigo'] as const;
export const NETWORK_NAMES: Record<string, string> = { mtn: 'MTN MoMo', telecel: 'Telecel Cash', airteltigo: 'AirtelTigo Money' };
/** Network from a +233 number's prefix (numbers can be ported, so callers may override). */
export function detectNetwork(e164: string): 'mtn' | 'telecel' | 'airteltigo' | null {
  const m = /^\+233(\d{2})\d{7}$/.exec(e164); return m ? PREFIXES[m[1]] ?? null : null;
}
export const publicCode = () => Array.from(crypto.randomBytes(12), b => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[b % 57]).join('');
export const money = (v: unknown) => { const n = typeof v === 'string' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && Math.round(n * 100) === n * 100 ? n : NaN; };

/* ------------------------------------------------------------------ *
 * Mobile-money collection adapters                                     *
 * ------------------------------------------------------------------ */
export interface CollectRequest { reference: string; phone: string; network: string; amount: number; description: string }
export interface CollectAdapter { requestPayment(r: CollectRequest): Promise<{ status: 'pending' | 'failed'; reason?: string }> }
export const mockCollectRequests: CollectRequest[] = [];
/** Paystack (a licensed payment service provider) is registered when PAYSTACK_SECRET_KEY is set; see paystack.ts. */
export const collectAdapters: Record<string, CollectAdapter> = {
  mock: { async requestPayment(r) { if (process.env.NODE_ENV !== 'production') { mockCollectRequests.push(r); if (mockCollectRequests.length > 500) mockCollectRequests.shift(); } return { status: 'pending' }; } },
};
configureCollectAdapters(collectAdapters);
/** Re-reads payment provider credentials (tests change the environment). */
export const reconfigureCollectAdapters = () => configureCollectAdapters(collectAdapters);
/** Test payments outside production; in production nothing is collected until a real provider is chosen. */
export const collectProvider = () => process.env.COLLECTIONS_PROVIDER || (process.env.NODE_ENV === 'production' ? 'none' : 'mock');

/** Creates a pending collection and asks the provider to prompt the payer's phone. */
export async function startCollection(client: PoolClient, c: { tenantId: string; source: 'invoice' | 'link' | 'ussd'; invoiceId?: string | null; linkId?: string | null; ussdSessionId?: string | null; phone: string; name?: string | null; network: string; amount: number; description: string }) {
  const provider = collectProvider(); const adapter = collectAdapters[provider];
  if (!adapter) throw Object.assign(new Error('No payment provider is configured.'), { status: 409, code: 'provider_unavailable' });
  const reference = 'TXR' + crypto.randomBytes(8).toString('hex').toUpperCase();
  const row = (await client.query(`INSERT INTO collections(tenant_id,source,invoice_id,link_id,ussd_session_id,payer_phone,payer_name,network,amount,provider_code,provider_reference,description)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [c.tenantId, c.source, c.invoiceId || null, c.linkId || null, c.ussdSessionId || null, c.phone, c.name || null, c.network, c.amount, provider, reference, c.description.slice(0, 200)])).rows[0];
  const r = await adapter.requestPayment({ reference, phone: c.phone, network: c.network, amount: c.amount, description: c.description }).catch(e => ({ status: 'failed' as const, reason: String(e?.message || 'provider_error').slice(0, 120) }));
  if (r.status === 'failed') { await client.query(`UPDATE collections SET status='failed', failure_reason=$2, completed_at=now() WHERE id=$1`, [row.id, r.reason || 'rejected']); row.status = 'failed'; row.failure_reason = r.reason; }
  return row;
}

/**
 * Records the provider's final answer. Idempotent: a second callback for the same payment changes nothing.
 * On success it updates the invoice and queues an SMS receipt (if the organisation has an approved sender ID).
 */
export async function completeCollection(db: Pool, collectionId: string, outcome: { status: 'successful' | 'failed'; reason?: string }) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const c = (await client.query(`SELECT c.*, t.display_name FROM collections c JOIN tenants t ON t.id=c.tenant_id WHERE c.id=$1 FOR UPDATE OF c`, [collectionId])).rows[0];
    if (!c) { await client.query('ROLLBACK'); return null; }
    if (c.status !== 'pending') { await client.query('ROLLBACK'); return { collection: c, changed: false }; }
    let note: string | null = outcome.status === 'failed' ? (outcome.reason || 'declined').slice(0, 120) : null;
    if (outcome.status === 'successful' && c.invoice_id) {
      const inv = (await client.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [c.invoice_id])).rows[0];
      if (inv) {
        const paid = Math.min(Number(inv.amount), Number(inv.amount_paid) + Number(c.amount));
        if (Number(inv.amount_paid) + Number(c.amount) > Number(inv.amount)) note = 'overpayment_review';
        await client.query(`UPDATE invoices SET amount_paid=$2, status=CASE WHEN $2 >= amount THEN 'paid' ELSE 'partially_paid' END, updated_at=now() WHERE id=$1`, [inv.id, paid]);
      }
    }
    await client.query(`UPDATE collections SET status=$2, failure_reason=$3, completed_at=now() WHERE id=$1`, [c.id, outcome.status, note]);
    if (outcome.status === 'successful') {
      const sender = (await client.query(`SELECT s.sender, s.provider_id FROM sender_ids s WHERE s.tenant_id=$1 AND s.status='approved' ORDER BY s.approved_at NULLS LAST LIMIT 1`, [c.tenant_id])).rows[0];
      const prov = (await client.query(`SELECT id FROM sms_providers WHERE code=$1`, [process.env.SMS_DEFAULT_PROVIDER || 'mock'])).rows[0];
      if (sender && prov) {
        const text = `Payment received: GHS ${Number(c.amount).toFixed(2)} to ${c.display_name}${c.description ? ` for ${c.description}` : ''}. Ref ${c.provider_reference}. Thank you.`.slice(0, 300);
        const m = await client.query(`INSERT INTO sms_messages(tenant_id,provider_id,phone_number,sender,body,status,queued_at,origin) VALUES($1,$2,$3,$4,$5,'queued',now(),'receipt') RETURNING id`, [c.tenant_id, prov.id, c.payer_phone, sender.sender, text]);
        await client.query('UPDATE collections SET receipt_message_id=$2 WHERE id=$1', [c.id, m.rows[0].id]);
      }
    }
    await client.query('COMMIT');
    return { collection: { ...c, status: outcome.status }, changed: true };
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}

/* ------------------------------------------------------------------ *
 * Programmable USSD                                                    *
 * ------------------------------------------------------------------ */
export type UssdNode =
  | { type: 'menu'; text: string; options: Array<{ key: string; label: string; next: string }> }
  | { type: 'input'; text: string; var: string; validate?: 'text' | 'number' | 'amount' | 'phone'; next: string }
  | { type: 'payment'; text: string; amount: string | number; description: string; next?: string }
  | { type: 'end'; text: string };
export interface UssdDefinition { start: string; nodes: Record<string, UssdNode> }
export const USSD_MAX_CHARS = 182; // the most a USSD screen reliably shows

export const STARTER_USSD: UssdDefinition = {
  start: 'home',
  nodes: {
    home: { type: 'menu', text: 'Welcome to {org}', options: [{ key: '1', label: 'Make a payment', next: 'amount' }, { key: '2', label: 'Opening hours', next: 'hours' }] },
    amount: { type: 'input', text: 'Enter amount (GHS)', var: 'amount', validate: 'amount', next: 'pay' },
    pay: { type: 'payment', text: 'Pay GHS {amount} to {org}?', amount: '{amount}', description: 'USSD payment' },
    hours: { type: 'end', text: 'We are open Monday to Saturday, 8am to 6pm.' },
  },
};

/** Returns a list of problems; empty means the definition is valid. */
export function validateUssd(def: any): string[] {
  const errs: string[] = [];
  if (!def || typeof def !== 'object' || typeof def.nodes !== 'object' || Array.isArray(def.nodes)) return ['Definition must have "start" and "nodes".'];
  const ids = Object.keys(def.nodes);
  if (!ids.length || ids.length > 60) errs.push('A USSD app needs 1–60 screens.');
  if (!def.nodes[def.start]) errs.push(`Start screen "${def.start}" does not exist.`);
  for (const id of ids) {
    const n = def.nodes[id]; const where = `Screen "${id}"`;
    if (!/^[a-z0-9_]{1,30}$/i.test(id)) errs.push(`${where}: names may use letters, numbers and _ only.`);
    if (!n || typeof n.text !== 'string' || !n.text.trim()) { errs.push(`${where}: text is required.`); continue; }
    if (n.text.length > 160) errs.push(`${where}: text is longer than 160 characters.`);
    const ref = (next: unknown, label: string) => { if (typeof next !== 'string' || !def.nodes[next]) errs.push(`${where}: ${label} goes to a screen that does not exist ("${next ?? ''}").`); };
    if (n.type === 'menu') {
      if (!Array.isArray(n.options) || n.options.length < 1 || n.options.length > 9) { errs.push(`${where}: a menu needs 1–9 options.`); continue; }
      const keys = new Set<string>();
      for (const o of n.options) {
        if (!o || typeof o.key !== 'string' || !/^[0-9#*]{1,2}$/.test(o.key)) errs.push(`${where}: option keys must be digits like 1, 2, 0.`);
        else if (keys.has(o.key)) errs.push(`${where}: option ${o.key} is used twice.`); else keys.add(o.key);
        if (!o?.label || String(o.label).length > 40) errs.push(`${where}: each option needs a label of up to 40 characters.`);
        ref(o?.next, `option ${o?.key}`);
      }
      const shown = n.text.length + n.options.reduce((a: number, o: any) => a + String(o.key).length + 2 + String(o.label || '').length + 1, 0);
      if (shown > USSD_MAX_CHARS) errs.push(`${where}: menu is ${shown} characters; a USSD screen shows about ${USSD_MAX_CHARS}.`);
    } else if (n.type === 'input') {
      if (typeof n.var !== 'string' || !/^[a-z][a-z0-9_]{0,29}$/.test(n.var) || ['phone', 'org'].includes(n.var)) errs.push(`${where}: give the answer a lowercase name (not "phone" or "org").`);
      if (n.validate && !['text', 'number', 'amount', 'phone'].includes(n.validate)) errs.push(`${where}: unknown validation "${n.validate}".`);
      ref(n.next, 'the answer');
    } else if (n.type === 'payment') {
      const fixed = typeof n.amount === 'number';
      if (!(fixed ? n.amount >= 1 && n.amount <= 10000 : typeof n.amount === 'string' && /^\{[a-z][a-z0-9_]*\}$/.test(n.amount))) errs.push(`${where}: amount must be a number (1–10,000) or an answer like {amount}.`);
      if (typeof n.description !== 'string' || !n.description.trim()) errs.push(`${where}: a payment needs a description.`);
      if (n.next !== undefined) ref(n.next, 'after payment');
    } else if (n.type !== 'end') errs.push(`${where}: unknown screen type "${n.type}".`);
  }
  return errs;
}

const fill = (text: string, data: Record<string, unknown>) => text.replace(/\{([a-z][a-z0-9_]*)\}/g, (_m, k) => (data[k] === undefined ? '' : String(data[k])));
function render(node: UssdNode, data: Record<string, unknown>, prefix = ''): string {
  let t = prefix + fill(node.text, data);
  if (node.type === 'menu') t += '\n' + node.options.map(o => `${o.key}. ${fill(o.label, data)}`).join('\n');
  if (node.type === 'payment') t += '\n1. Confirm\n2. Cancel';
  return t.slice(0, USSD_MAX_CHARS);
}
function check(kind: string | undefined, v: string): string | number | null {
  const s = v.trim();
  if (kind === 'number') return /^\d{1,12}$/.test(s) ? s : null;
  if (kind === 'amount') { const n = Number(s); return /^\d{1,6}(\.\d{1,2})?$/.test(s) && n >= 1 && n <= 10000 ? n.toFixed(2) : null; }
  if (kind === 'phone') { const d = s.replace(/\s/g, ''); return /^0\d{9}$/.test(d) ? '+233' + d.slice(1) : /^\+233\d{9}$/.test(d) ? d : null; }
  return s.length >= 1 && s.length <= 60 ? s : null;
}

export interface UssdState { node: string; data: Record<string, unknown>; invalid?: number }
export interface UssdStep { text: string; end: boolean; state: UssdState; payment?: { amount: number; description: string } }

/** Pure state machine: (definition, previous state or none, user input) → next screen. */
export function ussdStep(def: UssdDefinition, prev: UssdState | null, input: string, base: Record<string, unknown>): UssdStep {
  if (!prev) {
    const data = { ...base };
    const start = def.nodes[def.start];
    return { text: render(start, data), end: start.type === 'end', state: { node: def.start, data } };
  }
  const node = def.nodes[prev.node]; const data = { ...prev.data };
  const retry = (msg: string): UssdStep => {
    const invalid = (prev.invalid || 0) + 1;
    if (invalid >= 3) return { text: 'Too many invalid entries. Please dial again.', end: true, state: { ...prev, invalid } };
    return { text: render(node, data, msg + '\n'), end: false, state: { ...prev, invalid } };
  };
  const go = (id: string): UssdStep => { const n = def.nodes[id]; return { text: render(n, data), end: n.type === 'end', state: { node: id, data } }; };
  if (node.type === 'menu') { const o = node.options.find(x => x.key === input.trim()); return o ? go(o.next) : retry('Invalid choice.'); }
  if (node.type === 'input') { const v = check(node.validate, input); if (v === null) return retry(node.validate === 'amount' ? 'Enter an amount between 1 and 10,000.' : 'Invalid entry.'); data[node.var] = v; return go(node.next); }
  if (node.type === 'payment') {
    const choice = input.trim();
    if (choice === '2') return { text: 'Payment cancelled.', end: true, state: { node: prev.node, data } };
    if (choice !== '1') return retry('Reply 1 to confirm or 2 to cancel.');
    const amount = typeof node.amount === 'number' ? node.amount : Number(fill(node.amount, data));
    if (!Number.isFinite(amount) || amount < 1) return { text: 'This payment is not available. Please try again later.', end: true, state: { node: prev.node, data } };
    const after = node.next ? def.nodes[node.next] : null;
    const text = after ? render(after, { ...data, amount: amount.toFixed(2) }) : `You will receive a prompt to approve GHS ${amount.toFixed(2)}. Enter your PIN to complete.`;
    return { text: text.slice(0, USSD_MAX_CHARS), end: true, state: { node: node.next || prev.node, data }, payment: { amount: Math.round(amount * 100) / 100, description: fill(node.description, data).slice(0, 120) } };
  }
  return { text: render(node, data), end: true, state: prev };
}

/* ------------------------------------------------------------------ *
 * Two-way SMS                                                          *
 * ------------------------------------------------------------------ */
export const STOP_WORDS = ['STOP', 'END', 'UNSUBSCRIBE', 'OPTOUT'];
export const START_WORDS = ['START'];
export const firstWord = (body: string) => (body.trim().split(/\s+/)[0] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const secondWord = (body: string) => (body.trim().split(/\s+/)[1] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const personalise = renderMessage;

/* ------------------------------------------------------------------ *
 * Paystack: catching up on missed webhooks                             *
 * ------------------------------------------------------------------ */
const asPlatform = <T>(fn: () => Promise<T>) => runWithTenantContext({ tenantId: null, isPlatformOwner: true }, fn);

/**
 * Asks Paystack about pending payments that have had time to finish (payers have 3 minutes to approve).
 * Settles them exactly as a webhook would; a payment still unfinished after 30 minutes is marked failed.
 */
export function runPaystackReconcileOnce(db: Pool, limit = 25) {
  if (!process.env.PAYSTACK_SECRET_KEY) return Promise.resolve({ checked: 0, settled: 0 });
  installTenantRlsContext(db);
  return asPlatform(async () => {
    const client = await db.connect();
    let due: Array<{ id: string; provider_reference: string; amount: string; created_at: Date }>;
    try {
      await client.query('BEGIN');
      due = (await client.query(`SELECT id, provider_reference, amount, created_at FROM collections
          WHERE provider_code='paystack' AND status='pending' AND failure_reason IS DISTINCT FROM 'amount_mismatch_review'
            AND created_at < now() - interval '3 minutes' AND created_at > now() - interval '7 days'
            AND (provider_checked_at IS NULL OR provider_checked_at < now() - interval '3 minutes')
          ORDER BY provider_checked_at NULLS FIRST, created_at LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit])).rows;
      if (due.length) await client.query(`UPDATE collections SET provider_checked_at=now() WHERE id = ANY($1::uuid[])`, [due.map(d => d.id)]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    let settled = 0;
    for (const c of due) {
      const data = await paystackVerify(c.provider_reference).catch(() => null);
      if (!data) continue;                                   // Paystack unreachable: try again next time
      const outcome = paystackOutcome(data, Number(c.amount));
      if (outcome.status === 'successful' || outcome.status === 'failed') {
        const r = await completeCollection(db, c.id, outcome); if (r?.changed) settled++;
      } else if (outcome.status === 'review') {
        await db.query(`UPDATE collections SET failure_reason=$2 WHERE id=$1 AND status='pending'`, [c.id, outcome.reason]);
        console.error(`[payments] ${c.provider_reference}: Paystack reports success but the amount or currency differs; held for review.`);
      } else if (Date.now() - new Date(c.created_at).getTime() > 30 * 60_000) {
        const r = await completeCollection(db, c.id, { status: 'failed', reason: 'not_approved_in_time' }); if (r?.changed) settled++;
      }
    }
    return { checked: due.length, settled };
  });
}

/** Background payment checks in the API process (not in tests). */
export function startPaymentWorkers(db: Pool) {
  let running = false;
  const t = setInterval(async () => {
    if (running) return; running = true;
    try { await runPaystackReconcileOnce(db); } catch (e) { console.error('[worker:payment-reconcile]', (e as Error).message); } finally { running = false; }
  }, 2 * 60_000);
  t.unref();
  return () => clearInterval(t);
}
