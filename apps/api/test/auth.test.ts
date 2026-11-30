import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword, createAccessToken, verifyAccessToken, hashOpaque } from '../src/auth.js';

describe('M2 security primitives',()=>{
  it('hashes passwords and verifies only the correct password',async()=>{
    const hash=await hashPassword('correct horse battery staple');
    expect(hash).not.toContain('correct horse');
    expect(await verifyPassword('correct horse battery staple',hash)).toBe(true);
    expect(await verifyPassword('wrong password',hash)).toBe(false);
  });
  it('signs and validates short-lived access tokens',()=>{
    process.env.JWT_SECRET='test-secret-for-auth-tests';
    const token=createAccessToken({sub:'user-1',sid:'session-1',tenantId:'tenant-1'});
    expect(verifyAccessToken(token).sub).toBe('user-1');
    expect(()=>verifyAccessToken(token+'x')).toThrow();
  });
  it('hashes opaque refresh tokens deterministically',()=>{
    expect(hashOpaque('refresh')).toBe(hashOpaque('refresh'));
    expect(hashOpaque('refresh')).not.toBe(hashOpaque('different'));
  });
});
