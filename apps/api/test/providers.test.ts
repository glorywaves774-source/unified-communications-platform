/**
 * v20: real SMS providers (Arkesel, Hubtel), Paystack mobile money and the go-live checklist.
 * No network: every provider call goes through a fake that records the request.
 */
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  arkeselAdapter, arkeselStatus, configureSmsAdapters, hubtelAdapter, hubtelStatus, receiptAuthorised, receiptToken, receiptUrl, setProviderHttpForTests, type Http,
} from '../src/sms-providers.js';
import { configureCollectAdapters, localGhanaNumber, paystackCollectAdapter, paystackOutcome, paystackSignatureValid, paystackVerify } from '../src/paystack.js';
import { assertProviderConfiguration, readinessReport } from '../src/readiness.js';

type Call = { url: string; method: string; headers: Record<string, string>; body: any };
function fake(reply: (c: Call) => { status: number; body: any }) {
  const calls: Call[] = [];
  const http: Http = async (url, init) => { const c = { url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined }; calls.push(c); return reply(c); };
  setProviderHttpForTests(http);
  return calls;
}
const saved = { ...process.env };
afterEach(() => { setProviderHttpForTests(); process.env = { ...saved }; });

describe('Arkesel', () => {
  it('sends with the api-key header, a 233 number, the sender and a tokenised https delivery-report address', async () => {
    process.env.PROVIDER_WEBHOOK_SECRET = 'x'.repeat(32); process.env.APP_BASE_URL = 'https://textora.example.com/';
    const calls = fake(() => ({ status: 200, body: { status: 'success', data: [{ recipient: '233241234567', id: 'ark-9f1c' }] } }));
    const r = await arkeselAdapter('ark-key').submit({ to: '+233241234567', sender: 'TEXTORA', text: 'Hello' });
    expect(r).toMatchObject({ status: 'accepted', providerMessageId: 'ark-9f1c' });
    expect(calls[0].url).toBe('https://sms.arkesel.com/api/v2/sms/send');
    expect(calls[0].headers['api-key']).toBe('ark-key');
    expect(calls[0].body).toMatchObject({ sender: 'TEXTORA', message: 'Hello', recipients: ['233241234567'] });
    expect(calls[0].body.callback_url).toBe(`https://textora.example.com/api/v1/webhooks/sms/arkesel?token=${receiptToken('arkesel')}`);
    expect(JSON.stringify(r.raw)).not.toContain('ark-key');                       // the key never lands in stored responses
  });
  it('sandbox flag, no callback without https, and clear error codes', async () => {
    process.env.PROVIDER_WEBHOOK_SECRET = 'x'.repeat(32); process.env.APP_BASE_URL = 'http://localhost:5173';
    let calls = fake(() => ({ status: 200, body: { status: 'success', data: [{ id: 'a1' }] } }));
    await arkeselAdapter('k', { sandbox: true }).submit({ to: '+233241234567', sender: 'S', text: 't' });
    expect(calls[0].body.sandbox).toBe(true); expect(calls[0].body.callback_url).toBeUndefined();
    calls = fake(() => ({ status: 402, body: { status: 'error', message: 'Insufficient balance' } }));
    expect(await arkeselAdapter('k').submit({ to: '+233241234567', sender: 'S', text: 't' })).toMatchObject({ status: 'failed', errorCode: 'provider_insufficient_balance' });
    fake(() => ({ status: 401, body: { message: 'Unauthorized' } }));
    expect((await arkeselAdapter('k').submit({ to: '+233241234567', sender: 'S', text: 't' })).errorCode).toBe('provider_auth_failed');
  });
  it('maps delivery statuses', () => {
    expect(arkeselStatus('DELIVERED')).toBe('delivered');
    expect(arkeselStatus('NOT_DELIVERED')).toBe('failed');
    expect(arkeselStatus('PROHIBITED')).toBe('failed');
    expect(arkeselStatus('EXPIRED')).toBe('expired');
    expect(arkeselStatus('SUBMITTED')).toBe('accepted');
    expect(arkeselStatus('whatever')).toBeNull();
  });
});

describe('Hubtel', () => {
  it('sends with Basic auth and treats status 0 as accepted', async () => {
    const calls = fake(() => ({ status: 201, body: { rate: 0.0246, messageId: 'fab4-38', status: 0, networkId: '62002', statusDescription: 'request submitted successfully' } }));
    const r = await hubtelAdapter('cid', 'csecret').submit({ to: '+233201234567', sender: 'TEXTORA', text: 'Hi' });
    expect(r).toMatchObject({ status: 'accepted', providerMessageId: 'fab4-38' });
    expect(calls[0].url).toBe('https://sms.hubtel.com/v1/messages/send');
    expect(calls[0].headers.Authorization).toBe('Basic ' + Buffer.from('cid:csecret').toString('base64'));
    expect(calls[0].body).toEqual({ From: 'TEXTORA', To: '233201234567', Content: 'Hi' });
  });
  it('reports Hubtel refusals with a reason', async () => {
    fake(() => ({ status: 201, body: { status: 1, statusDescription: 'Invalid destination address' } }));
    expect((await hubtelAdapter('a', 'b').submit({ to: '+233201234567', sender: 'S', text: 't' })).errorCode).toBe('invalid_recipient');
    fake(() => ({ status: 201, body: { status: 12, statusDescription: 'Payment required' } }));
    expect((await hubtelAdapter('a', 'b').submit({ to: '+233201234567', sender: 'S', text: 't' })).errorCode).toBe('provider_insufficient_balance');
  });
  it('maps delivery statuses from status lookups', () => {
    expect(hubtelStatus('Delivered')).toBe('delivered');
    expect(hubtelStatus('Undeliverable')).toBe('failed');
    expect(hubtelStatus('Rejected')).toBe('failed');
    expect(hubtelStatus('Expired')).toBe('expired');
    expect(hubtelStatus('Sent')).toBe('accepted');
    expect(hubtelStatus('')).toBeNull();
  });
});

describe('provider registration and delivery-report tokens', () => {
  it('registers an adapter only when its credentials are present', () => {
    const into: Record<string, any> = { mock: {} };
    expect(configureSmsAdapters(into, {} as any).sort()).toEqual(['mock']);
    expect(configureSmsAdapters(into, { ARKESEL_API_KEY: 'k' } as any).sort()).toEqual(['arkesel', 'mock']);
    expect(configureSmsAdapters(into, { HUBTEL_SMS_CLIENT_ID: 'a' } as any).sort()).toEqual(['mock']);   // half the credentials is none
    expect(configureSmsAdapters(into, { HUBTEL_SMS_CLIENT_ID: 'a', HUBTEL_SMS_CLIENT_SECRET: 'b' } as any).sort()).toEqual(['hubtel', 'mock']);
  });
  it('tokens differ per provider, need a 24+ character secret, and are checked in constant time', () => {
    delete process.env.PROVIDER_WEBHOOK_SECRET;
    expect(receiptToken('arkesel')).toBeNull(); expect(receiptUrl('arkesel')).toBeUndefined();
    process.env.PROVIDER_WEBHOOK_SECRET = 's'.repeat(30);
    const t = receiptToken('arkesel')!;
    expect(t).toHaveLength(32); expect(t).not.toBe(receiptToken('hubtel'));
    expect(receiptAuthorised('arkesel', t, undefined)).toBe(true);
    expect(receiptAuthorised('hubtel', t, undefined)).toBe(false);
    expect(receiptAuthorised('arkesel', 'wrong', undefined)).toBe(false);
    expect(receiptAuthorised('mock', undefined, 's'.repeat(30))).toBe(true);
    expect(receiptAuthorised('mock', undefined, 'nope')).toBe(false);
  });
});

describe('Paystack', () => {
  it('charges in pesewas, GHS, with the local number and the right network code', async () => {
    const calls = fake(() => ({ status: 200, body: { status: true, data: { status: 'pay_offline', display_text: 'Please complete authorization on your phone' } } }));
    const pay = paystackCollectAdapter('sk_test_abc', 'pay@shop.example');
    expect(await pay.requestPayment({ reference: 'TXR0123456789ABCDEF', phone: '+233241234567', network: 'mtn', amount: 12.5, description: 'Invoice 7' })).toEqual({ status: 'pending' });
    expect(calls[0].url).toBe('https://api.paystack.co/charge');
    expect(calls[0].headers.Authorization).toBe('Bearer sk_test_abc');
    expect(calls[0].body).toMatchObject({ email: 'pay@shop.example', amount: '1250', currency: 'GHS', reference: 'TXR0123456789ABCDEF', mobile_money: { phone: '0241234567', provider: 'mtn' } });
    await pay.requestPayment({ reference: 'TXR0123456789ABCDE0', phone: '+233201234567', network: 'telecel', amount: 1, description: 'x' });
    await pay.requestPayment({ reference: 'TXR0123456789ABCDE1', phone: '+233271234567', network: 'airteltigo', amount: 1, description: 'x' });
    expect(calls.map(c => c.body.mobile_money.provider)).toEqual(['mtn', 'vod', 'atl']);
    expect(localGhanaNumber('+233551234567')).toBe('0551234567');
  });
  it('reports refusals and the OTP flow it cannot complete', async () => {
    fake(() => ({ status: 400, body: { status: false, message: 'Invalid phone number' } }));
    expect((await paystackCollectAdapter('k', 'a@b.co').requestPayment({ reference: 'TXR0000000000000000', phone: '+233241234567', network: 'mtn', amount: 5, description: 'x' })).status).toBe('failed');
    fake(() => ({ status: 200, body: { status: true, data: { status: 'send_otp' } } }));
    expect(await paystackCollectAdapter('k', 'a@b.co').requestPayment({ reference: 'TXR0000000000000001', phone: '+233201234567', network: 'telecel', amount: 5, description: 'x' })).toEqual({ status: 'failed', reason: 'otp_not_supported' });
  });
  it('registers only with a secret key and a payer email', () => {
    const into: Record<string, any> = { mock: {} };
    expect(configureCollectAdapters(into, { PAYSTACK_SECRET_KEY: 'sk_test_x' } as any)).toEqual(['mock']);
    expect(configureCollectAdapters(into, { PAYSTACK_SECRET_KEY: 'sk_test_x', EMAIL_FROM: 'no-reply@textora.example' } as any).sort()).toEqual(['mock', 'paystack']);
  });
  it('verifies the older X-Paystack-Signature over the exact bytes', () => {
    const env = { PAYSTACK_SECRET_KEY: 'sk_test_sig' } as any;
    const raw = Buffer.from('{"event":"charge.success","data":{"reference":"TXR1"}}');
    const sig = crypto.createHmac('sha512', 'sk_test_sig').update(raw).digest('hex');
    const h = (map: Record<string, string>) => (n: string) => map[n];
    expect(paystackSignatureValid(raw, h({ 'x-paystack-signature': sig }), env)).toBe(true);
    expect(paystackSignatureValid(Buffer.from(raw.toString().replace('TXR1', 'TXR2')), h({ 'x-paystack-signature': sig }), env)).toBe(false);
    expect(paystackSignatureValid(raw, h({}), env)).toBe(false);
    expect(paystackSignatureValid(undefined, h({ 'x-paystack-signature': sig }), env)).toBe(false);
  });
  it('verifies the newer timestamped Paystack-Signature and rejects old timestamps', () => {
    const env = { PAYSTACK_SECRET_KEY: 'sk_x', PAYSTACK_WEBHOOK_SIGNING_SECRET: 'whsec_abc123' } as any;
    const raw = Buffer.from('{"event":"charge.success"}'); const t = 1_800_000_000;
    const sig = crypto.createHmac('sha512', 'whsec_abc123').update(`${t}.${raw.toString()}`).digest('hex');
    const header = (v: string) => (n: string) => (n === 'paystack-signature' ? v : undefined);
    expect(paystackSignatureValid(raw, header(`t=${t},v1=whk_1:${sig}`), env, t + 10)).toBe(true);
    expect(paystackSignatureValid(raw, header(`t=${t},v1=whk_old:${'0'.repeat(128)},v1=whk_new:${sig}`), env, t)).toBe(true);   // key rotation
    expect(paystackSignatureValid(raw, header(`t=${t},v1=whk_1:${sig}`), env, t + 301)).toBe(false);                         // replay window
    expect(paystackSignatureValid(raw, header(`t=${t},v1=whk_1:${'a'.repeat(128)}`), env, t)).toBe(false);
  });
  it('counts money only when amount and currency match', () => {
    expect(paystackOutcome({ status: 'success', amount: 1250, currency: 'GHS' }, 12.5)).toEqual({ status: 'successful' });
    expect(paystackOutcome({ status: 'success', amount: 125, currency: 'GHS' }, 12.5)).toEqual({ status: 'review', reason: 'amount_mismatch_review' });
    expect(paystackOutcome({ status: 'success', amount: 1250, currency: 'NGN' }, 12.5).status).toBe('review');
    expect(paystackOutcome({ status: 'abandoned' }, 1)).toEqual({ status: 'failed', reason: 'paystack_abandoned' });
    expect(paystackOutcome({ status: 'ongoing' }, 1)).toEqual({ status: 'pending' });
  });
  it('looks up a transaction by reference', async () => {
    const calls = fake(() => ({ status: 200, body: { status: true, data: { status: 'success', amount: 500 } } }));
    expect(await paystackVerify('TXR0123', { PAYSTACK_SECRET_KEY: 'sk_test_v' } as any)).toMatchObject({ status: 'success' });
    expect(calls[0].url).toBe('https://api.paystack.co/transaction/verify/TXR0123');
  });
});

describe('go-live checklist and production rules', () => {
  it('lists what is missing on the preview without revealing secrets', () => {
    process.env.NODE_ENV = 'staging'; process.env.EMAIL_TRANSPORT = 'outbox'; process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_supersecret'; delete process.env.SMS_DEFAULT_PROVIDER; delete process.env.COLLECTIONS_PROVIDER;
    const r = readinessReport({ sms: ['mock'], payments: ['mock'] });
    expect(r.ready).toBe(false);
    const byKey = Object.fromEntries(r.items.map(i => [i.key, i]));
    expect(byKey.email.ok).toBe(false); expect(byKey.sms.ok).toBe(false); expect(byKey.payments.ok).toBe(false); expect(byKey.production.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('supersecret');
    expect(byKey.payments_live_key).toBeUndefined(); expect(byKey.sms_sandbox).toBeUndefined();     // not chosen yet: not listed
    process.env.COLLECTIONS_PROVIDER = 'paystack'; process.env.SMS_DEFAULT_PROVIDER = 'arkesel'; process.env.ARKESEL_SANDBOX = 'true';
    const later = Object.fromEntries(readinessReport({ sms: ['mock', 'arkesel'], payments: ['mock', 'paystack'] }).items.map(i => [i.key, i]));
    expect(later.payments_live_key.ok).toBe(false); expect(later.sms_sandbox.ok).toBe(false); expect(later.payments.detail).toMatch(/TEST key/);
  });
  it('production refuses the test SMS provider, test payments, sandbox and preview numbers', () => {
    process.env.NODE_ENV = 'production'; process.env.PROVIDER_WEBHOOK_SECRET = 'w'.repeat(30);
    delete process.env.SMS_DEFAULT_PROVIDER;
    expect(() => assertProviderConfiguration({ sms: ['mock'], payments: ['mock'] })).toThrow(/real SMS provider/);
    process.env.SMS_DEFAULT_PROVIDER = 'arkesel';
    expect(() => assertProviderConfiguration({ sms: ['mock'], payments: ['mock'] })).toThrow(/no credentials/);
    process.env.ARKESEL_SANDBOX = 'true';
    expect(() => assertProviderConfiguration({ sms: ['mock', 'arkesel'], payments: ['mock'] })).toThrow(/SANDBOX/);
    delete process.env.ARKESEL_SANDBOX; process.env.COLLECTIONS_PROVIDER = 'mock';
    expect(() => assertProviderConfiguration({ sms: ['mock', 'arkesel'], payments: ['mock'] })).toThrow(/test payments/);
    process.env.COLLECTIONS_PROVIDER = 'paystack';
    expect(() => assertProviderConfiguration({ sms: ['mock', 'arkesel'], payments: ['mock'] })).toThrow(/no credentials/);
    process.env.PREVIEW_TEST_NUMBERS = 'true';
    expect(() => assertProviderConfiguration({ sms: ['mock', 'arkesel'], payments: ['mock', 'paystack'] })).toThrow(/PREVIEW_TEST_NUMBERS/);
    delete process.env.PREVIEW_TEST_NUMBERS;
    expect(() => assertProviderConfiguration({ sms: ['mock', 'arkesel'], payments: ['mock', 'paystack'] })).not.toThrow();
    delete process.env.COLLECTIONS_PROVIDER;                                                    // payments may stay off
    expect(() => assertProviderConfiguration({ sms: ['mock', 'arkesel'], payments: ['mock'] })).not.toThrow();
  });
});
