import { describe, expect, it } from 'vitest';
import {
  base32Decode, base32Encode, decryptSecret, encryptSecret, hotp, newRecoveryCodes, normaliseRecoveryCode, otpauthUri, verifyTotp,
} from '../src/account-crypto.js';

// RFC 6238 Appendix B, SHA-1 seed "12345678901234567890". The RFC lists 8-digit
// values; the 6-digit code is the last six digits of each.
const RFC_SEED = Buffer.from('12345678901234567890');
const RFC_VECTORS: Array<[number, string]> = [
  [59, '287082'], [1111111109, '081804'], [1111111111, '050471'],
  [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130'],
];

describe('TOTP (RFC 6238)', () => {
  it.each(RFC_VECTORS)('matches the RFC test vector at t=%i', (t, expected) => {
    expect(hotp(RFC_SEED, Math.floor(t / 30))).toBe(expected);
  });
  it('accepts the current and adjacent steps only', () => {
    const now = 1_800_000_000_000; const step = Math.floor(now / 30000);
    expect(verifyTotp(RFC_SEED, hotp(RFC_SEED, step), now)).toBe(step);
    expect(verifyTotp(RFC_SEED, hotp(RFC_SEED, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(RFC_SEED, hotp(RFC_SEED, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(RFC_SEED, hotp(RFC_SEED, step + 2), now)).toBeNull();
    expect(verifyTotp(RFC_SEED, hotp(RFC_SEED, step - 2), now)).toBeNull();
  });
  it('rejects malformed codes', () => {
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 345']) expect(verifyTotp(RFC_SEED, bad)).toBeNull();
  });
});

describe('base32', () => {
  it('matches RFC 4648 vectors and round-trips', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Encode(RFC_SEED)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });
});

describe('secret encryption at rest', () => {
  it('round-trips, is randomised, and binds the ciphertext to the user id', () => {
    const a = encryptSecret(RFC_SEED, 'user-a');
    expect(a).not.toContain(base32Encode(RFC_SEED));
    expect(encryptSecret(RFC_SEED, 'user-a')).not.toBe(a);
    expect(decryptSecret(a, 'user-a').equals(RFC_SEED)).toBe(true);
    expect(() => decryptSecret(a, 'user-b')).toThrow();
    const [v, iv, tag, ct] = a.split(':');
    const flipped = Buffer.from(ct, 'base64url'); flipped[0] ^= 1;
    expect(() => decryptSecret([v, iv, tag, flipped.toString('base64url')].join(':'), 'user-a')).toThrow();
  });
});

describe('recovery codes and otpauth URI', () => {
  it('creates 10 distinct, well-formed codes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{2}$/);
    expect(normaliseRecoveryCode(' ABCD-EFGH-23 ')).toBe('abcdefgh23');
  });
  it('builds a standard otpauth URI', () => {
    expect(otpauthUri('ABC', 'a@b.test', 'UCP')).toBe('otpauth://totp/UCP%3Aa%40b.test?secret=ABC&issuer=UCP&algorithm=SHA1&digits=6&period=30');
  });
});
