import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response, NextFunction } from 'express';
import type { Pool, PoolClient } from 'pg';
import { runWithTenantContext } from './tenant-context.js';
import { emailVerificationRequired, unverifiedAllowed } from './verification-policy.js';

const scrypt = promisify(crypto.scrypt);
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_DAYS = 30;
const secret = () => {
  const value=process.env.JWT_SECRET;
  if(process.env.NODE_ENV==='production'&&(!value||value.length<32))
    throw new Error('JWT_SECRET must be configured with at least 32 characters in production.');
  return value || 'development-only-change-this-secret-before-deploying-ucp';
};

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, expected] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const actual = await scrypt(password, salt, 64) as Buffer;
  const expectedBuffer = Buffer.from(expected, 'hex');
  return actual.length === expectedBuffer.length && crypto.timingSafeEqual(actual, expectedBuffer);
}
export function hashOpaque(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function base64url(value: string | Buffer) { return Buffer.from(value).toString('base64url'); }
export function createAccessToken(payload: {sub:string; sid:string; tenantId:string|null}) {
  const now = Math.floor(Date.now()/1000);
  const body = base64url(JSON.stringify({ ...payload, iat:now, exp:now+ACCESS_TTL_SECONDS, iss:'ucp-api' }));
  const head = base64url(JSON.stringify({alg:'HS256',typ:'JWT'}));
  const data = `${head}.${body}`;
  const sig = crypto.createHmac('sha256', secret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}
export function verifyAccessToken(token: string): any {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token');
  const data = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', secret()).update(data).digest();
  const supplied = Buffer.from(parts[2], 'base64url');
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected,supplied)) throw new Error('Invalid token');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  if (payload.iss !== 'ucp-api' || payload.exp <= Math.floor(Date.now()/1000)) throw new Error('Expired token');
  return payload;
}
export function createRefreshToken() { return crypto.randomBytes(48).toString('base64url'); }
export function refreshExpiry() { return new Date(Date.now()+REFRESH_TTL_DAYS*86400000); }

export interface AuthContext {
  userId:string; sessionId:string; tenantId:string|null;
  role:string|null; permissions:string[]; isPlatformOwner:boolean;
}
declare global {
  namespace Express { interface Request { auth?: AuthContext } }
}
export function authMiddleware(pool: Pool) {
  return async (req:Request,res:Response,next:NextFunction) => {
    try {
      const cookieHeader=req.headers.cookie||'';
      const accessCookie=cookieHeader.split(';').map(v=>v.trim()).find(v=>v.startsWith('ucp_access='))?.slice('ucp_access='.length);
      if (!accessCookie) { res.status(401).json({error:'unauthorized',message:'Authenticated session cookie required.'}); return; }
      let payload:any;
      try { payload=verifyAccessToken(decodeURIComponent(accessCookie)); }
      catch { res.status(401).json({error:'invalid_token',message:'Access token is invalid or expired.'}); return; }
      const result=await pool.query(
        `SELECT s.id AS session_id,s.user_id,s.active_tenant_id,u.is_platform_owner,u.email_verified_at,
                m.status AS membership_status,r.code AS role,
                COALESCE(array_agg(p.code) FILTER (WHERE p.code IS NOT NULL),'{}') AS permissions
         FROM auth_sessions s JOIN users u ON u.id=s.user_id
         LEFT JOIN tenant_memberships m ON m.user_id=u.id AND m.tenant_id=s.active_tenant_id AND m.status='active'
         LEFT JOIN roles r ON r.id=m.role_id
         LEFT JOIN role_permissions rp ON rp.role_id=r.id
         LEFT JOIN permissions p ON p.id=rp.permission_id
         WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.status='active'
         GROUP BY s.id,u.id,m.status,r.code`,
        [payload.sid,payload.sub]);
      if (!result.rowCount) { res.status(401).json({error:'session_invalid',message:'Session is expired or revoked.'}); return; }
      const row=result.rows[0];
      if ((row.active_tenant_id || null) !== (payload.tenantId || null)) {
        res.status(401).json({error:'session_context_invalid',message:'Access token organisation context is no longer valid.'});
        return;
      }
      if (row.active_tenant_id && !row.membership_status && !row.is_platform_owner)
        { res.status(403).json({error:'membership_required',message:'Active organisation membership required.'}); return; }
      // G09: an unverified account may only reach the minimal set of routes needed to verify.
      if (!row.email_verified_at && emailVerificationRequired() && !unverifiedAllowed(req.method, (req.originalUrl||'').split('?')[0]))
        { res.status(403).json({error:'email_verification_required',message:'Verify your email address to continue. Check your inbox or request a new link.'}); return; }
      req.auth={userId:row.user_id,sessionId:row.session_id,tenantId:row.active_tenant_id,
        role:row.role,permissions:row.permissions,isPlatformOwner:row.is_platform_owner};
      runWithTenantContext({tenantId:row.active_tenant_id || null,isPlatformOwner:Boolean(row.is_platform_owner)},()=>next());
    } catch {
      // A valid token whose session cannot be checked (e.g. database outage) is NOT an invalid session:
      // answer 503 so clients retry instead of discarding a good sign-in.
      res.status(503).json({error:'session_check_unavailable',message:'Sign-in could not be checked right now. Please retry shortly.'}); return;
    }
  };
}
export function requirePermission(permission:string) {
  return (req:Request,res:Response,next:NextFunction) => {
    if (req.auth?.isPlatformOwner || req.auth?.permissions.includes(permission)) return next();
    res.status(403).json({error:'forbidden',message:`Permission required: ${permission}`});
  };
}
export async function writeAudit(client:Pool|PoolClient, userId:string, tenantId:string|null, action:string, resourceType:string, resourceId:string|null, req:Request) {
  await client.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [tenantId,userId,action,resourceType,resourceId,req.ip,req.get('user-agent')||null]);
}
