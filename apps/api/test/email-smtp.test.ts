import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SMTPServer } from 'smtp-server';
import { createEmailSender, resetEmailTransportForTests, assertEmailConfiguration } from '../src/email.js';

/** A local SMTP sink proves the real SMTP adapter end to end without any external provider. */
describe('email adapter: SMTP transport', () => {
  const received: Array<{ from: string; to: string[]; raw: string }> = [];
  let rejectNext = false;
  const server = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'], logger: false,
    onRcptTo(address, _session, cb) { if (rejectNext) { rejectNext = false; return cb(new Error('550 mailbox unavailable')); } cb(); },
    onData(stream, session, cb) {
      let raw = ''; stream.on('data', (c: Buffer) => { raw += c.toString(); });
      stream.on('end', () => { received.push({ from: String((session.envelope.mailFrom as any)?.address), to: session.envelope.rcptTo.map(r => r.address), raw }); cb(); });
    },
  });
  const saved = { ...process.env };
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const fakeDb: any = { query: async (sql: string, params: unknown[]) => { queries.push({ sql, params }); return { rows: [] }; } };

  beforeAll(async () => {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    Object.assign(process.env, { EMAIL_TRANSPORT: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String((server.server.address() as any).port), SMTP_SECURE: 'false', EMAIL_FROM: 'no-reply@ucp.test' });
    delete process.env.SMTP_USER; resetEmailTransportForTests();
  });
  afterAll(async () => { process.env = saved; resetEmailTransportForTests(); await new Promise<void>(r => server.close(() => r())); });

  it('delivers through SMTP and records metadata only (never the body with its link)', async () => {
    await createEmailSender(fakeDb)({ to: 'customer@example.test', subject: 'Verify your email', text: 'Link: https://x/?verify_email=SECRET123', purpose: 'email_verification' });
    expect(received).toHaveLength(1);
    expect(received[0].to).toEqual(['customer@example.test']);
    expect(received[0].from).toBe('no-reply@ucp.test');
    expect(received[0].raw).toContain('Subject: Verify your email');
    expect(received[0].raw).toContain('verify_email=SECRET123');
    const insert = queries.at(-1)!;
    expect(insert.sql).toContain("'smtp'");
    expect(JSON.stringify(insert.params)).not.toContain('SECRET123');
  });

  it('surfaces provider rejection as an error and records it', async () => {
    rejectNext = true;
    await expect(createEmailSender(fakeDb)({ to: 'x@example.test', subject: 's', text: 't', purpose: 'p' })).rejects.toThrow();
    expect(queries.at(-1)!.sql).toContain('error');
  });
});

describe('email adapter: production guards', () => {
  const saved = { ...process.env };
  afterAll(() => { process.env = saved; });
  it('refuses the local outbox transport in production', () => {
    Object.assign(process.env, { NODE_ENV: 'production', EMAIL_TRANSPORT: 'outbox' });
    expect(() => assertEmailConfiguration()).toThrow(/smtp/);
  });
  it('refuses disabling verification or a missing MFA key in production', () => {
    Object.assign(process.env, { NODE_ENV: 'production', EMAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.example', EMAIL_FROM: 'a@b.c', APP_BASE_URL: 'https://portal.example', REQUIRE_EMAIL_VERIFICATION: 'false', MFA_ENCRYPTION_KEY: 'x' });
    expect(() => assertEmailConfiguration()).toThrow(/verification/);
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true'; delete process.env.MFA_ENCRYPTION_KEY;
    expect(() => assertEmailConfiguration()).toThrow(/MFA_ENCRYPTION_KEY/);
    process.env.APP_BASE_URL = 'http://insecure.example'; process.env.MFA_ENCRYPTION_KEY = 'x';
    expect(() => assertEmailConfiguration()).toThrow(/https/);
  });
});
