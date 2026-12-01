import crypto from 'node:crypto';
import { providerHttp } from './sms-providers.js';

/**
 * Paystack mobile-money collections for Ghana (MTN MoMo, Telecel Cash, AirtelTigo Money).
 *
 *   PAYSTACK_SECRET_KEY               sk_test_… or sk_live_… (API calls; also signs the older X-Paystack-Signature)
 *   PAYSTACK_WEBHOOK_SIGNING_SECRET   optional whsec_… (the newer Paystack-Signature header, preferred when present)
 *   PAYSTACK_RECEIPT_EMAIL            optional: the email Paystack needs on each charge (defaults to EMAIL_FROM)
 *
 * Paystack needs a payer email; the public pay page does not ask payers for one, so the business's own
 * address is used. Amounts are sent in pesewas. Nothing here stores or logs the secret key.
 */
export interface PaystackCharge { reference: string; phone: string; network: string; amount: number; description: string }
export type PaymentOutcome = { status: 'successful' | 'failed'; reason?: string } | { status: 'pending' } | { status: 'review'; reason: string };

const API = 'https://api.paystack.co';
const NETWORK: Record<string, string> = { mtn: 'mtn', telecel: 'vod', airteltigo: 'atl' };

/** +233241234567 → 0241234567 (the format in Paystack's Ghana examples). */
export const localGhanaNumber = (e164: string) => { const d = e164.replace(/\D/g, ''); return d.startsWith('233') ? '0' + d.slice(3) : d; };
export const pesewas = (amount: number) => Math.round(amount * 100);
const headers = (key: string) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' });

export function paystackCollectAdapter(secretKey: string, email: string) {
  return {
    async requestPayment(r: PaystackCharge): Promise<{ status: 'pending' | 'failed'; reason?: string }> {
      const provider = NETWORK[r.network];
      if (!provider) return { status: 'failed', reason: 'unsupported_network' };
      const res = await providerHttp(`${API}/charge`, {
        method: 'POST', headers: headers(secretKey),
        body: JSON.stringify({
          email, amount: String(pesewas(r.amount)), currency: 'GHS', reference: r.reference,
          mobile_money: { phone: localGhanaNumber(r.phone), provider },
          metadata: { source: 'textora', description: r.description.slice(0, 120) },
        }),
      });
      const b = res.body || {};
      const state = String(b.data?.status || '').toLowerCase();
      if (res.status >= 200 && res.status < 300 && b.status === true && ['pay_offline', 'pending', 'success', 'ongoing', 'processing'].includes(state)) return { status: 'pending' };
      if (state === 'send_otp') return { status: 'failed', reason: 'otp_not_supported' };
      const why = String(b.data?.gateway_response || b.data?.message || b.message || 'rejected').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 60);
      return { status: 'failed', reason: res.status === 401 ? 'provider_auth_failed' : `paystack_${why || 'rejected'}` };
    },
  };
}

/** Registers the Paystack adapter when PAYSTACK_SECRET_KEY and a payer email are set. */
export function configureCollectAdapters(into: Record<string, any>, env: NodeJS.ProcessEnv = process.env): string[] {
  delete into.paystack;
  const email = env.PAYSTACK_RECEIPT_EMAIL || env.EMAIL_FROM || '';
  if (env.PAYSTACK_SECRET_KEY && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) into.paystack = paystackCollectAdapter(env.PAYSTACK_SECRET_KEY, email);
  return Object.keys(into);
}

/**
 * Checks a webhook's signature against the exact bytes received.
 * Prefers the newer Paystack-Signature header (t=…,v1=whk_…:hex) with a 5-minute clock window; falls back to the
 * older X-Paystack-Signature (HMAC-SHA512 of the body with the secret key).
 */
export function paystackSignatureValid(raw: Buffer | undefined, header: (name: string) => string | undefined, env: NodeJS.ProcessEnv = process.env, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!raw) return false;
  const eq = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const signed = header('paystack-signature');
  const signingSecret = env.PAYSTACK_WEBHOOK_SIGNING_SECRET || '';
  if (signed && signingSecret) {
    const parts = signed.split(',').map(p => p.trim());
    const t = parts.find(p => p.startsWith('t='))?.slice(2) || '';
    if (!/^\d{9,11}$/.test(t) || Math.abs(nowSeconds - Number(t)) > 300) return false;
    const expected = crypto.createHmac('sha512', signingSecret).update(Buffer.concat([Buffer.from(`${t}.`), raw])).digest('hex');
    return parts.filter(p => p.startsWith('v1=')).some(p => { const v = p.slice(3); const sig = v.includes(':') ? v.slice(v.indexOf(':') + 1) : v; return eq(sig.toLowerCase(), expected); });
  }
  const legacy = header('x-paystack-signature');
  const key = env.PAYSTACK_SECRET_KEY || '';
  if (!legacy || !key) return false;
  return eq(legacy.toLowerCase(), crypto.createHmac('sha512', key).update(raw).digest('hex'));
}

/**
 * What a Paystack transaction means for a collection. Money is only counted when Paystack says success AND the
 * amount and currency match what was asked for; anything else that succeeded is held for review.
 */
export function paystackOutcome(data: any, expectedAmount: number): PaymentOutcome {
  const status = String(data?.status || '').toLowerCase();
  if (status === 'success') {
    if (String(data?.currency || 'GHS').toUpperCase() !== 'GHS' || Number(data?.amount) !== pesewas(expectedAmount)) return { status: 'review', reason: 'amount_mismatch_review' };
    return { status: 'successful' };
  }
  if (['failed', 'abandoned', 'reversed', 'cancelled'].includes(status)) return { status: 'failed', reason: `paystack_${status}` };
  return { status: 'pending' };
}

/** Asks Paystack for the current state of a transaction (used when a webhook may have been missed). */
export async function paystackVerify(reference: string, env: NodeJS.ProcessEnv = process.env): Promise<any | null> {
  const key = env.PAYSTACK_SECRET_KEY; if (!key) return null;
  const res = await providerHttp(`${API}/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET', headers: headers(key) });
  if (res.status === 404) return { status: 'not_found' };
  if (res.status < 200 || res.status >= 300 || res.body?.status !== true) return null;
  return res.body.data;
}
