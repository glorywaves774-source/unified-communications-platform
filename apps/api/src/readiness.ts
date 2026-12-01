import { emailTransportName } from './email.js';

/**
 * Technical go-live checklist for the Platform Owner, and the provider rules production enforces.
 * Only reports whether settings are present; never returns secret values.
 */
export interface ReadinessItem { key: string; area: string; label: string; ok: boolean; detail: string; action?: string }

const set = (k: string) => Boolean((process.env[k] || '').trim());
const isProd = () => process.env.NODE_ENV === 'production';

export function readinessReport(registered: { sms: string[]; payments: string[] }) {
  const sms = process.env.SMS_DEFAULT_PROVIDER || 'mock';
  const pay = process.env.COLLECTIONS_PROVIDER || (isProd() ? 'none' : 'mock');
  const base = process.env.APP_BASE_URL || '';
  const email = emailTransportName();
  const items: ReadinessItem[] = [
    { key: 'email', area: 'Email', label: 'Real email service connected', ok: email === 'smtp' && set('SMTP_HOST') && set('EMAIL_FROM'),
      detail: email === 'smtp' ? `Sending through ${process.env.SMTP_HOST || '(no SMTP_HOST)'} as ${process.env.EMAIL_FROM || '(no EMAIL_FROM)'}.` : 'Emails are only written to the outbox; password-reset links appear in the logs.',
      action: 'Set EMAIL_TRANSPORT=smtp, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and EMAIL_FROM (an address on a domain verified with the email service).' },
    { key: 'email_verification', area: 'Email', label: 'New accounts must confirm their email', ok: process.env.REQUIRE_EMAIL_VERIFICATION !== 'false',
      detail: process.env.REQUIRE_EMAIL_VERIFICATION === 'false' ? 'Off: new accounts open straight away.' : 'On.',
      action: 'After real email works, set REQUIRE_EMAIL_VERIFICATION=true.' },
    { key: 'sms', area: 'SMS', label: 'Real SMS provider sending', ok: sms !== 'mock' && registered.sms.includes(sms),
      detail: sms === 'mock' ? 'Only the test provider is active: no text reaches a phone.' : registered.sms.includes(sms) ? `Sending through ${sms}${sms === 'arkesel' && process.env.ARKESEL_SANDBOX === 'true' ? ' in sandbox mode (nothing is delivered)' : ''}.` : `SMS_DEFAULT_PROVIDER=${sms} but its credentials are missing.`,
      action: 'Arkesel: ARKESEL_API_KEY and SMS_DEFAULT_PROVIDER=arkesel. Hubtel: HUBTEL_SMS_CLIENT_ID, HUBTEL_SMS_CLIENT_SECRET and SMS_DEFAULT_PROVIDER=hubtel. Register each sender ID with the provider too.' },
    { key: 'sms_sandbox', area: 'SMS', label: 'Arkesel sandbox switched off', ok: !(sms === 'arkesel' && process.env.ARKESEL_SANDBOX === 'true'),
      detail: process.env.ARKESEL_SANDBOX === 'true' ? 'ARKESEL_SANDBOX=true: Arkesel accepts messages but does not deliver them.' : 'Not in sandbox mode.', action: 'Remove ARKESEL_SANDBOX once test sends look right.' },
    { key: 'sms_receipts', area: 'SMS', label: 'Delivery reports can reach Textora', ok: sms === 'hubtel' || (/^https:\/\//.test(base) && (process.env.PROVIDER_WEBHOOK_SECRET || '').length >= 24),
      detail: sms === 'hubtel' ? 'Hubtel statuses are fetched every 2 minutes.' : /^https:\/\//.test(base) ? 'Arkesel is given a tokenised https callback address with every message.' : 'APP_BASE_URL must be an https address.',
      action: 'Keep APP_BASE_URL on https and PROVIDER_WEBHOOK_SECRET at 24+ characters.' },
    { key: 'payments', area: 'Payments', label: 'Real mobile-money payments', ok: pay === 'paystack' && registered.payments.includes('paystack'),
      detail: pay === 'mock' ? 'Test mode: no money moves.' : pay === 'none' ? 'No payment provider chosen: pay pages cannot take payments.' : registered.payments.includes(pay) ? `Collecting through ${pay}${(process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_test_') ? ' with a TEST key (no real money)' : ''}.` : `COLLECTIONS_PROVIDER=${pay} but its credentials are missing.`,
      action: 'Set PAYSTACK_SECRET_KEY, COLLECTIONS_PROVIDER=paystack and (optionally) PAYSTACK_RECEIPT_EMAIL. In Paystack, set the webhook URL to <APP_BASE_URL>/api/v1/webhooks/paystack.' },
    { key: 'payments_live_key', area: 'Payments', label: 'Paystack live key (not a test key)', ok: pay !== 'paystack' || (process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_live_'),
      detail: (process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_test_') ? 'A test key is set: payments are simulated by Paystack.' : 'OK.', action: 'Swap in the sk_live_ key when Paystack has activated the business.' },
    { key: 'payments_signing', area: 'Payments', label: 'Paystack webhook signing secret', ok: pay !== 'paystack' || set('PAYSTACK_WEBHOOK_SIGNING_SECRET'),
      detail: set('PAYSTACK_WEBHOOK_SIGNING_SECRET') ? 'Webhooks are checked with the newer timestamped signature.' : 'Webhooks are checked with the older secret-key signature (still secure, but Paystack has deprecated it).',
      action: 'Generate a webhook signing secret in Paystack (Developers > API configuration) and set PAYSTACK_WEBHOOK_SIGNING_SECRET.' },
    { key: 'test_numbers', area: 'Numbers', label: 'Preview test numbers switched off', ok: process.env.PREVIEW_TEST_NUMBERS !== 'true',
      detail: process.env.PREVIEW_TEST_NUMBERS === 'true' ? 'Eight fake TEST numbers are offered under Virtual numbers.' : 'Off.', action: 'Remove PREVIEW_TEST_NUMBERS before launch.' },
    { key: 'production', area: 'Platform', label: 'Production mode', ok: isProd(),
      detail: isProd() ? 'NODE_ENV=production: production safety checks are enforced.' : `NODE_ENV=${process.env.NODE_ENV || 'development'}: production checks are off.`,
      action: 'When everything above is green, set NODE_ENV=production. Start-up then refuses fake email, the test SMS provider and test payments.' },
    { key: 'metrics', area: 'Monitoring', label: 'Metrics protected and enabled', ok: (process.env.METRICS_TOKEN || '').length >= 24,
      detail: (process.env.METRICS_TOKEN || '').length >= 24 ? 'GET /metrics is on and needs the bearer token.' : '/metrics is off.', action: 'Set METRICS_TOKEN (24+ random characters) and point a monitoring service at /metrics.' },
    { key: 'backup_heartbeat', area: 'Backups', label: 'Off-site backup heartbeat', ok: set('BACKUP_HEARTBEAT_URL'),
      detail: set('BACKUP_HEARTBEAT_URL') ? 'Successful backups ping the heartbeat address.' : 'No off-site backup is being confirmed.', action: 'Run scripts/backup-encrypted.sh daily to off-site storage and set BACKUP_HEARTBEAT_URL.' },
  ];
  // Provider-specific lines only appear once that provider is chosen, so nothing irrelevant shows as "ready".
  const relevant = items.filter(i => !(i.key === 'sms_sandbox' && sms !== 'arkesel') && !(['payments_live_key', 'payments_signing'].includes(i.key) && pay !== 'paystack'));
  return { ready: relevant.every(i => i.ok), environment: process.env.NODE_ENV || 'development', items: relevant };
}

/** Production refuses to start with a test or unconfigured SMS or payment provider (email is checked in email.ts). */
export function assertProviderConfiguration(registered: { sms: string[]; payments: string[] }): void {
  if (!isProd()) return;
  const sms = process.env.SMS_DEFAULT_PROVIDER || 'mock';
  if (sms === 'mock') throw new Error('Production requires a real SMS provider: set SMS_DEFAULT_PROVIDER=arkesel or hubtel with its credentials.');
  if (!registered.sms.includes(sms)) throw new Error(`SMS_DEFAULT_PROVIDER=${sms} has no credentials configured.`);
  if (sms === 'arkesel' && process.env.ARKESEL_SANDBOX === 'true') throw new Error('ARKESEL_SANDBOX must be off in production.');
  if ((process.env.PROVIDER_WEBHOOK_SECRET || '').length < 24) throw new Error('PROVIDER_WEBHOOK_SECRET (24+ characters) is required in production.');
  const pay = process.env.COLLECTIONS_PROVIDER || 'none';
  if (pay === 'mock') throw new Error('COLLECTIONS_PROVIDER=mock (test payments) is not allowed in production.');
  if (pay !== 'none' && !registered.payments.includes(pay)) throw new Error(`COLLECTIONS_PROVIDER=${pay} has no credentials configured.`);
  if (process.env.PREVIEW_TEST_NUMBERS === 'true') throw new Error('PREVIEW_TEST_NUMBERS must be off in production.');
}
