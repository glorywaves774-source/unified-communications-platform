import nodemailer, { type Transporter } from 'nodemailer';
import type { Pool } from 'pg';

/**
 * Email delivery adapter.
 *
 * EMAIL_TRANSPORT=outbox (default outside production): messages are written to
 *   the email_outbox table (and, in development, printed to the API console) so
 *   flows can be exercised locally and in tests WITHOUT any real provider.
 * EMAIL_TRANSPORT=smtp: messages are sent through an authorised SMTP provider
 *   configured with SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASSWORD/SMTP_SECURE.
 *   Only metadata (never the body, which contains single-use links) is recorded.
 *
 * Production refuses the outbox transport: no email is ever "sent" by pretending.
 */
export interface OutgoingEmail { to: string; subject: string; text: string; purpose: string }
export type EmailSender = (message: OutgoingEmail) => Promise<void>;

export function emailTransportName(): 'outbox' | 'smtp' {
  const configured = (process.env.EMAIL_TRANSPORT || '').toLowerCase();
  if (configured === 'smtp') return 'smtp';
  if (configured && configured !== 'outbox') throw new Error(`Unsupported EMAIL_TRANSPORT: ${configured}`);
  return 'outbox';
}

export function assertEmailConfiguration(): void {
  const transport = emailTransportName();
  if (process.env.NODE_ENV === 'production') {
    if (transport !== 'smtp') throw new Error('Production requires EMAIL_TRANSPORT=smtp with an authorised provider.');
    for (const key of ['SMTP_HOST', 'EMAIL_FROM', 'APP_BASE_URL']) if (!process.env[key]) throw new Error(`${key} is required in production.`);
    if (!/^https:\/\//.test(process.env.APP_BASE_URL!)) throw new Error('APP_BASE_URL must use https in production.');
    if (process.env.REQUIRE_EMAIL_VERIFICATION === 'false') throw new Error('Email verification cannot be disabled in production.');
    if (!process.env.MFA_ENCRYPTION_KEY) throw new Error('MFA_ENCRYPTION_KEY is required in production.');
  }
}

let smtp: Transporter | undefined;
function smtpTransport(): Transporter {
  if (smtp) return smtp;
  const port = Number(process.env.SMTP_PORT || 587);
  smtp = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    requireTLS: process.env.SMTP_REQUIRE_TLS !== 'false' && process.env.NODE_ENV === 'production',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  return smtp;
}
/** Test hook: drop the cached transporter after changing SMTP_* variables. */
export const resetEmailTransportForTests = () => { smtp = undefined; };

export function createEmailSender(db: Pool): EmailSender {
  return async ({ to, subject, text, purpose }) => {
    const transport = emailTransportName();
    if (transport === 'smtp') {
      try {
        await smtpTransport().sendMail({ from: process.env.EMAIL_FROM || 'no-reply@localhost', to, subject, text });
        await db.query(`INSERT INTO email_outbox(to_address,subject,purpose,transport,sent_at) VALUES($1,$2,$3,'smtp',now())`, [to, subject, purpose]);
      } catch (error: any) {
        await db.query(`INSERT INTO email_outbox(to_address,subject,purpose,transport,error) VALUES($1,$2,$3,'smtp',$4)`,
          [to, subject, purpose, String(error?.message || error).slice(0, 500)]).catch(() => {});
        throw error;
      }
      return;
    }
    await db.query(`INSERT INTO email_outbox(to_address,subject,body_text,purpose,transport) VALUES($1,$2,$3,$4,'outbox')`, [to, subject, text, purpose]);
    // Printed for local development, or for a non-production preview that opts in with EMAIL_OUTBOX_LOG=true.
    if (process.env.NODE_ENV === 'development' || (process.env.EMAIL_OUTBOX_LOG === 'true' && process.env.NODE_ENV !== 'production')) {
      console.log(`\n[dev email outbox] to=${to} purpose=${purpose}\nSubject: ${subject}\n${text}\n`);
    }
  };
}

export const appBaseUrl = () => (process.env.APP_BASE_URL || 'http://localhost:5173').replace(/\/+$/, '');
export const brandName = () => process.env.BRAND_NAME || 'Unified Communications';
