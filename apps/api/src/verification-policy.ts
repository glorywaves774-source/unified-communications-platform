// G09 email-verification policy (kept dependency-free to avoid import cycles).
/** Paths an authenticated but unverified user may still call. */
export const UNVERIFIED_ALLOWED = new Set([
  'GET /api/v1/auth/me', 'POST /api/v1/auth/logout', 'POST /api/v1/auth/email/resend',
  'GET /api/v1/auth/sessions', 'GET /api/v1/organisations',
]);
export const emailVerificationRequired = () => process.env.REQUIRE_EMAIL_VERIFICATION !== 'false';
export function unverifiedAllowed(method: string, path: string): boolean {
  if (UNVERIFIED_ALLOWED.has(`${method} ${path}`)) return true;
  return method === 'DELETE' && /^\/api\/v1\/auth\/sessions\/[^/]+$/.test(path);
}

