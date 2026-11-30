import crypto from 'node:crypto';

/* ------------------------------------------------------------------ *
 * Base32 (RFC 4648, no padding) — the encoding authenticator apps use *
 * ------------------------------------------------------------------ */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/* ------------------------------------------------------------------ *
 * TOTP (RFC 6238): HMAC-SHA1, 6 digits, 30-second steps               *
 * ------------------------------------------------------------------ */
export const TOTP_STEP_SECONDS = 30;
export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(code % 1_000_000).padStart(6, '0');
}
export const currentTotpStep = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
export function totp(secret: Buffer, nowMs = Date.now()): string { return hotp(secret, currentTotpStep(nowMs)); }

/**
 * Verifies a 6-digit code within ±window steps (clock drift) and returns the
 * matched step, or null. Callers MUST reject steps <= the last accepted step
 * to prevent replay of an observed code.
 */
export function verifyTotp(secret: Buffer, code: string, nowMs = Date.now(), window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const step = currentTotpStep(nowMs);
  let matched: number | null = null;
  for (let i = -window; i <= window; i++) {
    const candidate = Buffer.from(hotp(secret, step + i));
    // Compare every candidate (no early exit) in constant time per comparison.
    if (crypto.timingSafeEqual(candidate, Buffer.from(code))) matched = step + i;
  }
  return matched;
}
export function newTotpSecret(): Buffer { return crypto.randomBytes(20); }
export function otpauthUri(secretB32: string, accountEmail: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${accountEmail}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SECONDS}`;
}

/* ------------------------------------------------------------------ *
 * Encryption at rest for MFA secrets: AES-256-GCM, AAD = user id      *
 * ------------------------------------------------------------------ */
let warnedDevKey = false;
function mfaKey(): Buffer {
  const configured = process.env.MFA_ENCRYPTION_KEY;
  if (configured) {
    const key = Buffer.from(configured, 'base64');
    if (key.length !== 32) throw new Error('MFA_ENCRYPTION_KEY must be 32 bytes, base64-encoded.');
    return key;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('MFA_ENCRYPTION_KEY is required in production.');
  if (!warnedDevKey && process.env.NODE_ENV === 'development') {
    warnedDevKey = true; console.warn('[security] MFA_ENCRYPTION_KEY not set: using a development-only derived key.');
  }
  return crypto.createHash('sha256').update('ucp-dev-mfa-key:' + (process.env.JWT_SECRET || 'development-only')).digest();
}
export function encryptSecret(plain: Buffer, userId: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', mfaKey(), iv);
  cipher.setAAD(Buffer.from(userId));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
}
export function decryptSecret(stored: string, userId: string): Buffer {
  const [v, iv, tag, ct] = stored.split(':');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Unsupported secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', mfaKey(), Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]);
}

/* ------------------------------------------------------------------ *
 * Opaque single-use tokens and recovery codes                         *
 * ------------------------------------------------------------------ */
export const newOpaqueToken = () => crypto.randomBytes(32).toString('base64url');
export const sha256Hex = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
/** 10 recovery codes like "k7m2-p9qx-4t" (50 bits each), shown once, stored hashed. */
export function newRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const s = base32Encode(crypto.randomBytes(7)).slice(0, 10).toLowerCase();
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 10)}`;
  });
}
export const normaliseRecoveryCode = (c: string) => c.trim().toLowerCase().replace(/[^a-z2-7]/g, '');
