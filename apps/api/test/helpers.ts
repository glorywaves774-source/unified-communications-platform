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
    await pool.query(`DELETE FROM rate_limit_buckets WHERE bucket_key LIKE ANY (ARRAY['mfa-verify-ip:%','pw-forgot-ip:%','pw-reset:%','email-verify:%','api:%'])`);
  } finally { await pool.end(); }
}
