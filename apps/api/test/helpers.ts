import pg from 'pg';
/**
 * Test-only: clears the IP-keyed limiter windows. Every test request comes from
 * 127.0.0.1, so repeated runs within 15 minutes would otherwise (correctly) be
 * throttled. Per-account limits are unaffected and are asserted by the tests.
 */
export async function resetIpRateLimits(): Promise<void> {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    await pool.query(`DELETE FROM rate_limit_buckets WHERE bucket_key LIKE ANY (ARRAY['mfa-verify-ip:%','pw-forgot-ip:%','pw-reset:%','email-verify:%','api:%','pay-ip:%','pay-phone:%','unsubscribe:%'])`);
  } finally { await pool.end(); }
}

/** Reads the newest single-use link of a purpose from the local email outbox. */
export async function latestEmailToken(email: string, param: 'verify_email' | 'reset_password'): Promise<string> {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const r = await pool.query(`SELECT body_text FROM email_outbox WHERE lower(to_address)=lower($1) AND body_text LIKE $2 ORDER BY created_at DESC LIMIT 1`, [email, `%${param}=%`]);
    const m = /[?&](?:verify_email|reset_password)=([A-Za-z0-9_-]+)/.exec(r.rows[0]?.body_text || '');
    if (!m) throw new Error(`no ${param} email for ${email}`);
    return m[1];
  } finally { await pool.end(); }
}

