import express, { type Request } from 'express';
import crypto from 'node:crypto';
import helmet from 'helmet';
import cors from 'cors';
import pg, { type Pool } from 'pg';
import { existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { installTenantRlsContext } from './tenant-context.js';
import { mountAccountSecurity, type AccountSecurityHooks } from './account-security.js';
import { assertEmailConfiguration } from './email.js';
import { metricsMiddleware, metricsRoute } from './metrics.js';
import { mountCompliance } from './compliance.js';
import { authMiddleware, createAccessToken, createRefreshToken, hashOpaque, hashPassword, refreshExpiry, verifyPassword, writeAudit, requirePermission } from './auth.js';

const { Pool: PgPool } = pg;
const pool: Pool = new PgPool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_MAX || 15), idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS || 15000), query_timeout: Number(process.env.DB_QUERY_TIMEOUT_MS || 20000) });
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const slugify=(s:string)=>s.toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48);
const safeUser=(u:any)=>({id:u.id,email:u.email,fullName:u.full_name,isPlatformOwner:u.is_platform_owner,emailVerified:Boolean(u.email_verified_at),mfaEnabled:Boolean(u.mfa_enabled)});
const cookieSecure=()=>process.env.NODE_ENV==='production'||process.env.COOKIE_SECURE==='true';
const cookieSameSite=()=>process.env.COOKIE_SAME_SITE || (cookieSecure()?'none':'lax');
const setSessionCookies=(res:express.Response,accessToken:string,refreshToken:string)=>{
  const secure=cookieSecure()?'; Secure':''; const sameSite=cookieSameSite();
  res.append('Set-Cookie',`ucp_access=${encodeURIComponent(accessToken)}; Path=/api/v1; HttpOnly; SameSite=${sameSite}; Max-Age=900${secure}`);
  res.append('Set-Cookie',`ucp_refresh=${encodeURIComponent(refreshToken)}; Path=/api/v1/auth; HttpOnly; SameSite=${sameSite}; Max-Age=2592000${secure}`);
  const csrf=crypto.randomBytes(32).toString('base64url');
  res.append('Set-Cookie',`ucp_csrf=${csrf}; Path=/api/v1; SameSite=${sameSite}; Max-Age=2592000${secure}`);
  res.setHeader('X-CSRF-Token',csrf);
};
const clearSessionCookies=(res:express.Response)=>{
  const secure=cookieSecure()?'; Secure':''; const sameSite=cookieSameSite();
  res.append('Set-Cookie',`ucp_access=; Path=/api/v1; HttpOnly; SameSite=${sameSite}; Max-Age=0${secure}`);
  res.append('Set-Cookie',`ucp_refresh=; Path=/api/v1/auth; HttpOnly; SameSite=${sameSite}; Max-Age=0${secure}`);
  res.append('Set-Cookie',`ucp_csrf=; Path=/api/v1; SameSite=${sameSite}; Max-Age=0${secure}`);
};
const cookieValue=(req:Request,name:string)=>{const prefix=`${name}=`;return (req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(prefix))?.slice(prefix.length);};
const asyncRoute=(fn:(req:express.Request,res:express.Response,next:express.NextFunction)=>Promise<any>)=>(req:express.Request,res:express.Response,next:express.NextFunction)=>{fn(req,res,next).catch(next);};

export function createApp(db:Pool=pool) {
  installTenantRlsContext(db);
  assertEmailConfiguration();
  let accountSecurity: AccountSecurityHooks | undefined;
  const app=express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' }, referrerPolicy: { policy: 'no-referrer' } }));
  const allowedOrigins=(process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map(v=>v.trim()).filter(Boolean);
  app.use(cors({origin:(origin,callback)=>{ if(!origin || allowedOrigins.includes(origin)) return callback(null,true); return callback(new Error('Origin is not allowed by CORS')); },credentials:true,methods:['GET','POST','PUT','PATCH','DELETE','OPTIONS'],allowedHeaders:['Content-Type','Idempotency-Key','X-Request-ID','X-CSRF-Token'],exposedHeaders:['X-Request-ID','X-CSRF-Token']}));
  app.use(express.json({limit:process.env.JSON_BODY_LIMIT || '512kb',strict:true}));
  app.get('/api/v1/auth/csrf',(_req,res)=>{
    const secure=cookieSecure()?'; Secure':''; const sameSite=cookieSameSite();
    const token=crypto.randomBytes(32).toString('base64url');
    res.append('Set-Cookie',`ucp_csrf=${token}; Path=/api/v1; SameSite=${sameSite}; Max-Age=2592000${secure}`);
    res.setHeader('X-CSRF-Token',token); res.json({csrfToken:token});
  });
  app.use('/api/v1',(req,res,next)=>{
    if(!['POST','PUT','PATCH','DELETE'].includes(req.method)) return next();
    const origin=req.get('origin');
    if(origin&&!allowedOrigins.includes(origin)) return res.status(403).json({error:'csrf_origin_rejected',message:'Request origin is not allowed.'});
    const cookie=cookieValue(req,'ucp_csrf'); const header=req.get('x-csrf-token');
    if(!cookie||!header||cookie.length!==header.length||!crypto.timingSafeEqual(Buffer.from(cookie),Buffer.from(header)))
      return res.status(403).json({error:'csrf_validation_failed',message:'A valid CSRF token is required.'});
    next();
  });
  app.use((req,res,next)=>{ const upstreamId=req.header('x-request-id'); const trustedUpstreamId=upstreamId && /^[a-zA-Z0-9._-]{8,80}$/.test(upstreamId) ? upstreamId : undefined; const requestId=crypto.randomUUID(); (req as any).requestId=requestId; if(trustedUpstreamId) (req as any).upstreamRequestId=trustedUpstreamId; res.setHeader('X-Request-ID',requestId); res.setHeader('X-Content-Type-Options','nosniff'); next(); });
  app.use(metricsMiddleware());
  // Shared PostgreSQL fixed-window limiter. Unlike an in-process Map, counters are
  // atomic and shared by every API replica using the same database. Redis can later
  // replace this adapter without changing the public rate-limit contract.
  // Per-IP API requests per minute (default 240). Raise only for controlled load tests.
  const apiLimit=Math.max(1,Number(process.env.API_RATE_LIMIT_PER_MINUTE||240));
  app.use('/api/v1', asyncRoute(async(req,res,next)=>{
    if(req.path==='/' || req.path==='/auth/csrf') { next(); return; }
    const now=Date.now(); const windowMs=60_000; const windowStart=Math.floor(now/windowMs)*windowMs;
    const identity=crypto.createHash('sha256').update(String(req.ip||req.socket.remoteAddress||'unknown')).digest('hex');
    const bucketKey=`api:${identity}:${windowStart}`;
    try {
      const result=await db.query(
        `INSERT INTO rate_limit_buckets(bucket_key,window_started_at,request_count,expires_at)
         VALUES($1,to_timestamp($2/1000.0),1,to_timestamp(($2+$3)/1000.0))
         ON CONFLICT(bucket_key) DO UPDATE SET request_count=rate_limit_buckets.request_count+1
         RETURNING request_count`,[bucketKey,windowStart,windowMs]
      );
      const count=Number(result.rows[0]?.request_count||0); const reset=Math.ceil((windowStart+windowMs)/1000);
      res.setHeader('RateLimit-Limit',String(apiLimit)); res.setHeader('RateLimit-Remaining',String(Math.max(0,apiLimit-count))); res.setHeader('RateLimit-Reset',String(reset));
      if(count>apiLimit){res.status(429).json({error:'rate_limited',message:'API request limit exceeded. Retry after the current window.',requestId:(req as any).requestId});return;}
      // Opportunistic bounded cleanup; expiry is not relied on for enforcement.
      if(now%300_000<1000) void db.query('DELETE FROM rate_limit_buckets WHERE expires_at < now()').catch(()=>{});
      next();
    } catch(error) {
      // Fail closed: inability to enforce a security control must not silently bypass it.
      res.status(503).json({error:'rate_limit_unavailable',message:'Request protection is temporarily unavailable. Please retry shortly.',requestId:(req as any).requestId});
    }
  }));

  app.get('/health',(_req,res)=>res.status(200).json({status:'ok',service:'unified-communications-api',stage:'M11-security-performance',liveTelecomConnectivity:false,timestamp:new Date().toISOString()}));
  app.get('/metrics',metricsRoute(db));
  app.get('/ready',asyncRoute(async(_req,res)=>{
    let databaseConnected=false;
    try { await db.query('SELECT 1'); databaseConnected=true; } catch {}
    res.status(databaseConnected?200:503).json({status:databaseConnected?'ready':'not_ready',databaseConnected,redisConfigured:Boolean(process.env.REDIS_URL)});
  }));
  app.get('/api/v1',(_req,res)=>res.json({name:'Unified Communications Platform API',version:'1.5.0',channels:['sms','voice','whatsapp','email','webchat','contact-centre','omnichannel'],availability:'M11-security-performance-foundation',productionEnabled:false}));

  // Shared login-attempt guard: key includes a one-way hash of IP + normalised email.
  const loginGuard=(req:Request,res:express.Response,next:express.NextFunction)=>{
    const now=Date.now(); const windowMs=15*60*1000; const windowStart=Math.floor(now/windowMs)*windowMs;
    const identity=crypto.createHash('sha256').update(`${req.ip||req.socket.remoteAddress||'unknown'}:${String(req.body?.email||'').trim().toLowerCase()}`).digest('hex');
    const key=`login:${identity}:${windowStart}`;
    db.query(`INSERT INTO rate_limit_buckets(bucket_key,window_started_at,request_count,expires_at)
      VALUES($1,to_timestamp($2/1000.0),1,to_timestamp(($2+$3)/1000.0))
      ON CONFLICT(bucket_key) DO UPDATE SET request_count=rate_limit_buckets.request_count+1
      RETURNING request_count`,[key,windowStart,windowMs]).then(result=>{
        if(Number(result.rows[0]?.request_count||0)>10){res.status(429).json({error:'rate_limited',message:'Too many attempts. Try again later.'});return;}
        next();
      }).catch(()=>res.status(503).json({error:'rate_limit_unavailable',message:'Authentication protection is temporarily unavailable.'}));
  };

  app.post('/api/v1/auth/register',asyncRoute(async(req,res)=>{
    const {email,password,fullName,organisationName}=req.body||{};
    if(typeof email!=='string'||!emailPattern.test(email)||email.length>254) return res.status(400).json({error:'validation_error',message:'A valid email address is required.'});
    if(typeof password!=='string'||password.length<12||password.length>128) return res.status(400).json({error:'validation_error',message:'Password must contain 12 to 128 characters.'});
    if(typeof fullName!=='string'||fullName.trim().length<2||fullName.length>120) return res.status(400).json({error:'validation_error',message:'Full name is required.'});
    if(typeof organisationName!=='string'||organisationName.trim().length<2||organisationName.length>160) return res.status(400).json({error:'validation_error',message:'Organisation name is required.'});
    const client=await db.connect();
    try {
      await client.query('BEGIN');
      const exists=await client.query('SELECT id FROM users WHERE lower(email)=lower($1)',[email.trim()]);
      if(exists.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'email_exists',message:'An account with this email already exists.'});}
      const ownerEmail=(process.env.PLATFORM_OWNER_EMAIL||'').toLowerCase();
      const isOwner=Boolean(ownerEmail&&ownerEmail===email.trim().toLowerCase());
      const passHash=await hashPassword(password);
      const userResult=await client.query(`INSERT INTO users(email,full_name,password_hash,status,is_platform_owner)
        VALUES(lower($1),$2,$3,'active',$4) RETURNING *`,[email.trim(),fullName.trim(),passHash,isOwner]);
      const user=userResult.rows[0];
      const base=slugify(organisationName);
      const slug=`${base||'organisation'}-${user.id.slice(0,8)}`;
      const tenantResult=await client.query(`INSERT INTO tenants(legal_name,display_name,slug,status)
        VALUES($1,$1,$2,'active') RETURNING id,legal_name,display_name,slug,status`,[organisationName.trim(),slug]);
      const tenant=tenantResult.rows[0];
      const role=await client.query("SELECT id FROM roles WHERE code='tenant_admin'");
      await client.query("INSERT INTO tenant_memberships(tenant_id,user_id,role_id,status) VALUES($1,$2,$3,'active')",[tenant.id,user.id,role.rows[0].id]);
      const refresh=createRefreshToken();
      const session=await client.query(`INSERT INTO auth_sessions(user_id,active_tenant_id,refresh_token_hash,expires_at,ip_address,user_agent)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[user.id,tenant.id,hashOpaque(refresh),refreshExpiry(),req.ip,req.get('user-agent')||null]);
      await writeAudit(client,user.id,tenant.id,'auth.register','user',user.id,req);
      await client.query('COMMIT');
      const access=createAccessToken({sub:user.id,sid:session.rows[0].id,tenantId:tenant.id}); setSessionCookies(res,access,refresh);
      // Verification email failure must not undo a committed registration; the user can resend.
      let verificationEmailSent=true;
      try { await accountSecurity!.sendVerificationEmail(user,req); } catch(err) { verificationEmailSent=false; console.error('[email] verification delivery failed',(err as Error).message); }
      res.status(201).json({user:safeUser(user),organisation:tenant,tokenType:'Cookie',expiresIn:900,verificationEmailSent});
    } catch(e:any) { await client.query('ROLLBACK'); if(e.code==='23505') return res.status(409).json({error:'conflict',message:'Account or organisation conflict.'}); throw e; }
    finally { client.release(); }
  }));

  /** Issues a session for a fully authenticated user (password, plus MFA when enabled). */
  const completeLogin=async(user:any,req:Request,res:express.Response,method:string)=>{
    const memberships=await db.query(`SELECT t.id,t.display_name,t.slug,r.code AS role FROM tenant_memberships m
      JOIN tenants t ON t.id=m.tenant_id JOIN roles r ON r.id=m.role_id
      WHERE m.user_id=$1 AND m.status='active' AND t.status='active' ORDER BY t.created_at`,[user.id]);
    const activeTenant=memberships.rows[0]?.id||null;
    const refresh=createRefreshToken();
    const client=await db.connect();
    try {
      await client.query('BEGIN');
      const session=await client.query(`INSERT INTO auth_sessions(user_id,active_tenant_id,refresh_token_hash,expires_at,ip_address,user_agent)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[user.id,activeTenant,hashOpaque(refresh),refreshExpiry(),req.ip,req.get('user-agent')||null]);
      await writeAudit(client,user.id,activeTenant,`auth.login.${method}`,'session',session.rows[0].id,req);
      await client.query('COMMIT');
      const access=createAccessToken({sub:user.id,sid:session.rows[0].id,tenantId:activeTenant}); setSessionCookies(res,access,refresh);
      res.json({user:safeUser(user),organisations:memberships.rows,activeOrganisationId:activeTenant,tokenType:'Cookie',expiresIn:900});
    } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  };

  app.post('/api/v1/auth/login',loginGuard,asyncRoute(async(req,res)=>{
    const {email,password}=req.body||{};
    if(typeof email!=='string'||typeof password!=='string') return res.status(400).json({error:'validation_error',message:'Email and password are required.'});
    const found=await db.query('SELECT * FROM users WHERE lower(email)=lower($1)',[email.trim()]);
    const user=found.rows[0];
    if(!user||user.status!=='active'||(user.locked_until&&new Date(user.locked_until)>new Date())||!user.password_hash||!(await verifyPassword(password,user.password_hash))) {
      if(user?.id) await db.query(`UPDATE users SET failed_login_attempts=failed_login_attempts+1,
        locked_until=CASE WHEN failed_login_attempts+1>=10 THEN now()+interval '15 minutes' ELSE locked_until END WHERE id=$1`,[user.id]);
      return res.status(401).json({error:'invalid_credentials',message:'Email or password is incorrect.'});
    }
    await db.query('UPDATE users SET failed_login_attempts=0,locked_until=NULL WHERE id=$1',[user.id]);
    if(user.mfa_enabled){
      // Password was correct, but no session is issued until the second factor succeeds.
      const challengeToken=await accountSecurity!.createMfaChallenge(user.id,req);
      await writeAudit(db,user.id,null,'auth.login.mfa_challenge','user',user.id,req);
      return res.status(200).json({mfaRequired:true,challengeToken,expiresIn:300});
    }
    await completeLogin(user,req,res,'password');
  }));

  app.post('/api/v1/auth/refresh',asyncRoute(async(req,res)=>{
    const rawToken=cookieValue(req,'ucp_refresh'); const token=rawToken?decodeURIComponent(rawToken):req.body?.refreshToken;
    if(typeof token!=='string'||token.length<40) return res.status(400).json({error:'validation_error',message:'Refresh token is required.'});
    const client=await db.connect();
    try {
      await client.query('BEGIN');
      const result=await client.query(`SELECT s.*,u.status AS user_status FROM auth_sessions s JOIN users u ON u.id=s.user_id
        WHERE s.refresh_token_hash=$1 FOR UPDATE`,[hashOpaque(token)]);
      const old=result.rows[0];
      if(!old||old.revoked_at||new Date(old.expires_at)<=new Date()||old.user_status!=='active') {
        if (old?.revoked_at && old.replaced_by_session_id) {
          await client.query(`WITH RECURSIVE chain AS (
            SELECT id,replaced_by_session_id FROM auth_sessions WHERE id=$1
            UNION ALL SELECT s.id,s.replaced_by_session_id FROM auth_sessions s
            JOIN chain c ON s.id=c.replaced_by_session_id
          ) UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now())
            WHERE id IN (SELECT id FROM chain)`,[old.id]);
          await client.query('COMMIT');
        } else await client.query('ROLLBACK');
        return res.status(401).json({error:'refresh_invalid',message:'Refresh token is invalid, expired or already used. Related sessions were revoked where token reuse was detected.'});
      }
      const nextRefresh=createRefreshToken();
      const next=await client.query(`INSERT INTO auth_sessions(user_id,active_tenant_id,refresh_token_hash,expires_at,ip_address,user_agent)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[old.user_id,old.active_tenant_id,hashOpaque(nextRefresh),refreshExpiry(),req.ip,req.get('user-agent')||null]);
      await client.query('UPDATE auth_sessions SET revoked_at=now(),replaced_by_session_id=$2,last_used_at=now() WHERE id=$1',[old.id,next.rows[0].id]);
      await writeAudit(client,old.user_id,old.active_tenant_id,'auth.refresh','session',next.rows[0].id,req);
      await client.query('COMMIT');
      setSessionCookies(res,createAccessToken({sub:old.user_id,sid:next.rows[0].id,tenantId:old.active_tenant_id}),nextRefresh);
      res.json({tokenType:'Cookie',expiresIn:900});
    } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  const authenticate=authMiddleware(db);
  accountSecurity=mountAccountSecurity(app,{db,asyncRoute,authenticate,completeLogin});
  mountCompliance(app,db,authenticate,asyncRoute);
  app.post('/api/v1/auth/logout',authenticate,asyncRoute(async(req,res)=>{
    const client=await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE auth_sessions SET revoked_at=now(),last_used_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',[req.auth!.sessionId,req.auth!.userId]);
      await writeAudit(client,req.auth!.userId,req.auth!.tenantId,'auth.logout','session',req.auth!.sessionId,req);
      await client.query('COMMIT');
      clearSessionCookies(res); res.json({message:'Session revoked.'});
    } catch(e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));
  // Session inventory and revocation are scoped strictly to the authenticated user.
  app.get('/api/v1/auth/sessions',authenticate,asyncRoute(async(req,res)=>{
    const rows=await db.query(`SELECT id,ip_address,user_agent,created_at,last_used_at,expires_at,revoked_at,
      (id=$2) AS current FROM auth_sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,[req.auth!.userId,req.auth!.sessionId]);
    res.json({sessions:rows.rows});
  }));
  app.delete('/api/v1/auth/sessions/:id',authenticate,asyncRoute(async(req,res)=>{
    if(req.params.id===req.auth!.sessionId) return res.status(400).json({error:'current_session_requires_logout',message:'Use the logout endpoint to revoke the current session.'});
    const result=await db.query(`UPDATE auth_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`,[req.params.id,req.auth!.userId]);
    if(!result.rowCount) return res.status(404).json({error:'session_not_found_or_revoked'});
    await writeAudit(db,req.auth!.userId,req.auth!.tenantId,'auth.session.revoke','session',req.params.id,req);
    res.json({message:'Session revoked.'});
  }));

  app.get('/api/v1/auth/me',authenticate,asyncRoute(async(req,res)=>{
    const user=await db.query('SELECT id,email,full_name,is_platform_owner,email_verified_at,mfa_enabled FROM users WHERE id=$1',[req.auth!.userId]);
    const orgs=await db.query(`SELECT t.id,t.display_name,t.slug,r.code AS role FROM tenant_memberships m
      JOIN tenants t ON t.id=m.tenant_id JOIN roles r ON r.id=m.role_id
      WHERE m.user_id=$1 AND m.status='active' AND t.status='active' ORDER BY t.display_name`,[req.auth!.userId]);
    res.json({user:safeUser(user.rows[0]),organisations:orgs.rows,activeOrganisationId:req.auth!.tenantId,role:req.auth!.role,permissions:req.auth!.permissions});
  }));

  app.get('/api/v1/organisations',authenticate,asyncRoute(async(req,res)=>{
    const rows=await db.query(`SELECT t.id,t.display_name,t.legal_name,t.slug,t.status,r.code AS role
      FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id JOIN roles r ON r.id=m.role_id
      WHERE m.user_id=$1 AND m.status='active' AND t.status='active' ORDER BY t.display_name`,[req.auth!.userId]);
    res.json({organisations:rows.rows});
  }));
  app.post('/api/v1/organisations',authenticate,asyncRoute(async(req,res)=>{
    const name=req.body?.name;
    if(typeof name!=='string'||name.trim().length<2||name.length>160) return res.status(400).json({error:'validation_error',message:'Organisation name must contain 2 to 160 characters.'});
    const client=await db.connect();
    try {
      await client.query('BEGIN');
      const slug=`${slugify(name)}-${cryptoRandomSuffix()}`;
      const tenant=(await client.query(`INSERT INTO tenants(legal_name,display_name,slug,status) VALUES($1,$1,$2,'active') RETURNING id,display_name,slug,status`,[name.trim(),slug])).rows[0];
      const role=(await client.query("SELECT id FROM roles WHERE code='tenant_admin'")).rows[0];
      await client.query("INSERT INTO tenant_memberships(tenant_id,user_id,role_id,status) VALUES($1,$2,$3,'active')",[tenant.id,req.auth!.userId,role.id]);
      await writeAudit(client,req.auth!.userId,tenant.id,'organisation.create','tenant',tenant.id,req);
      await client.query('COMMIT');
      res.status(201).json({organisation:tenant});
    } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));
  app.post('/api/v1/organisations/:id/switch',authenticate,asyncRoute(async(req,res)=>{
    const membership=await db.query(`SELECT t.id FROM tenants t JOIN tenant_memberships m ON m.tenant_id=t.id
      WHERE t.id=$1 AND m.user_id=$2 AND m.status='active' AND t.status='active'`,[req.params.id,req.auth!.userId]);
    if(!membership.rowCount) return res.status(403).json({error:'organisation_access_denied',message:'You do not have active access to this organisation.'});
    const refresh=createRefreshToken();
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      const session=(await client.query(`INSERT INTO auth_sessions(user_id,active_tenant_id,refresh_token_hash,expires_at,ip_address,user_agent)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[req.auth!.userId,req.params.id,hashOpaque(refresh),refreshExpiry(),req.ip,req.get('user-agent')||null])).rows[0];
      await client.query('UPDATE auth_sessions SET revoked_at=now() WHERE id=$1',[req.auth!.sessionId]);
      await writeAudit(client,req.auth!.userId,req.params.id,'organisation.switch','tenant',req.params.id,req);
      await client.query('COMMIT');
      setSessionCookies(res,createAccessToken({sub:req.auth!.userId,sid:session.id,tenantId:req.params.id}),refresh);
      res.json({activeOrganisationId:req.params.id,tokenType:'Cookie',expiresIn:900});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }));

  // M7 Contact Centre & Agent Workspace: tenant-scoped queue, agent and interaction operations.
  const ensureCcTenant=(req:Request,res:express.Response)=>{if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected'});return null;}return req.auth.tenantId;};
  app.get('/api/v1/contact-centre/queues',authenticate,requirePermission('cc:read'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const rows=await db.query(`SELECT q.*,COUNT(DISTINCT qa.agent_id)::int AS agent_count,COUNT(DISTINCT i.id) FILTER(WHERE i.status IN ('waiting','assigned','active','on_hold','wrap_up'))::int AS open_interactions FROM cc_queues q LEFT JOIN cc_queue_agents qa ON qa.queue_id=q.id LEFT JOIN cc_interactions i ON i.queue_id=q.id WHERE q.tenant_id=$1 GROUP BY q.id ORDER BY q.name`,[tenantId]);res.json({queues:rows.rows});}));
  app.post('/api/v1/contact-centre/queues',authenticate,requirePermission('cc:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const {name,description,channel='voice',strategy='round_robin',maxWaitSeconds=300}=req.body||{};if(typeof name!=='string'||name.trim().length<2||!['voice','sms','whatsapp','email','webchat'].includes(channel)||!['round_robin','longest_idle','skills_based','manual'].includes(strategy)||!Number.isInteger(maxWaitSeconds)||maxWaitSeconds<1||maxWaitSeconds>86400)return res.status(400).json({error:'validation_error',message:'Provide a queue name, supported channel, routing strategy and valid wait limit.'});const row=(await db.query(`INSERT INTO cc_queues(tenant_id,name,description,channel,strategy,max_wait_seconds,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[tenantId,name.trim(),description||null,channel,strategy,maxWaitSeconds,req.auth!.userId])).rows[0];await writeAudit(db,req.auth!.userId,tenantId,'cc.queue.create','cc_queue',row.id,req);res.status(201).json({queue:row});}));
  app.get('/api/v1/contact-centre/agents',authenticate,requirePermission('cc:read'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const rows=await db.query(`SELECT a.id,a.user_id,a.display_name,a.presence,a.max_concurrent,a.last_presence_at,COUNT(i.id) FILTER(WHERE i.status IN ('assigned','active','on_hold','wrap_up'))::int AS active_interactions FROM cc_agents a LEFT JOIN cc_interactions i ON i.agent_id=a.id AND i.tenant_id=a.tenant_id WHERE a.tenant_id=$1 GROUP BY a.id ORDER BY a.display_name`,[tenantId]);res.json({agents:rows.rows});}));
  app.post('/api/v1/contact-centre/agents/me',authenticate,requirePermission('cc:agent'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const displayName=String(req.body?.displayName||'').trim();if(displayName.length<2||displayName.length>120)return res.status(400).json({error:'validation_error',message:'Display name must contain 2 to 120 characters.'});const row=(await db.query(`INSERT INTO cc_agents(tenant_id,user_id,display_name,presence) VALUES($1,$2,$3,'available') ON CONFLICT(tenant_id,user_id) DO UPDATE SET display_name=EXCLUDED.display_name,updated_at=now() RETURNING *`,[tenantId,req.auth!.userId,displayName])).rows[0];await writeAudit(db,req.auth!.userId,tenantId,'cc.agent.register','cc_agent',row.id,req);res.status(201).json({agent:row});}));
  app.patch('/api/v1/contact-centre/agents/me/presence',authenticate,requirePermission('cc:agent'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const presence=req.body?.presence;if(!['offline','available','busy','break','wrap_up'].includes(presence))return res.status(400).json({error:'validation_error',message:'Unsupported agent presence.'});const row=(await db.query(`UPDATE cc_agents SET presence=$1,last_presence_at=now(),updated_at=now() WHERE tenant_id=$2 AND user_id=$3 RETURNING *`,[presence,tenantId,req.auth!.userId])).rows[0];if(!row)return res.status(404).json({error:'agent_not_registered'});await writeAudit(db,req.auth!.userId,tenantId,'cc.agent.presence','cc_agent',row.id,req);res.json({agent:row});}));
  app.post('/api/v1/contact-centre/queues/:id/join',authenticate,requirePermission('cc:agent'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const agent=(await db.query('SELECT id FROM cc_agents WHERE tenant_id=$1 AND user_id=$2',[tenantId,req.auth!.userId])).rows[0];const queue=await db.query("SELECT id FROM cc_queues WHERE id=$1 AND tenant_id=$2 AND status='active'",[req.params.id,tenantId]);if(!agent||!queue.rowCount)return res.status(404).json({error:'agent_or_queue_not_found'});await db.query('INSERT INTO cc_queue_agents(queue_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[req.params.id,agent.id]);await writeAudit(db,req.auth!.userId,tenantId,'cc.queue.self_join','cc_queue',req.params.id,req);res.status(201).json({message:'You joined the queue.'});}));
  app.post('/api/v1/contact-centre/interactions/:id/claim',authenticate,requirePermission('cc:agent'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const agent=(await db.query("SELECT id FROM cc_agents WHERE tenant_id=$1 AND user_id=$2 AND presence='available'",[tenantId,req.auth!.userId])).rows[0];if(!agent)return res.status(409).json({error:'agent_not_available'});const interaction=(await db.query("SELECT queue_id FROM cc_interactions WHERE id=$1 AND tenant_id=$2 AND status IN ('waiting','assigned')",[req.params.id,tenantId])).rows[0];if(!interaction)return res.status(404).json({error:'interaction_not_claimable'});if(interaction.queue_id){const membership=await db.query('SELECT 1 FROM cc_queue_agents WHERE queue_id=$1 AND agent_id=$2',[interaction.queue_id,agent.id]);if(!membership.rowCount)return res.status(409).json({error:'join_queue_first'});}const row=(await db.query("UPDATE cc_interactions SET agent_id=$1,status='assigned',updated_at=now() WHERE id=$2 AND tenant_id=$3 AND status='waiting' AND agent_id IS NULL RETURNING *",[agent.id,req.params.id,tenantId])).rows[0];if(!row)return res.status(409).json({error:'interaction_already_claimed'});await db.query("INSERT INTO cc_interaction_events(tenant_id,interaction_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'claimed',$4::jsonb)",[tenantId,row.id,req.auth!.userId,JSON.stringify({agentId:agent.id})]);await writeAudit(db,req.auth!.userId,tenantId,'cc.interaction.claim','cc_interaction',row.id,req);res.json({interaction:row});}));
  app.post('/api/v1/contact-centre/queues/:id/agents',authenticate,requirePermission('cc:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const {agentId,priority=100}=req.body||{};const q=await db.query('SELECT id FROM cc_queues WHERE id=$1 AND tenant_id=$2',[req.params.id,tenantId]);const a=await db.query('SELECT id FROM cc_agents WHERE id=$1 AND tenant_id=$2',[agentId,tenantId]);if(!q.rowCount||!a.rowCount)return res.status(404).json({error:'queue_or_agent_not_found'});await db.query('INSERT INTO cc_queue_agents(queue_id,agent_id,priority) VALUES($1,$2,$3) ON CONFLICT(queue_id,agent_id) DO UPDATE SET priority=EXCLUDED.priority',[req.params.id,agentId,Number.isInteger(priority)?priority:100]);await writeAudit(db,req.auth!.userId,tenantId,'cc.queue.agent_add','cc_queue',req.params.id,req);res.status(201).json({message:'Agent added to queue.'});}));
  app.get('/api/v1/contact-centre/interactions',authenticate,requirePermission('cc:read'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const status=String(req.query.status||'');const params:any[]=[tenantId];let filter='';if(status){params.push(status);filter=' AND i.status=$2';}const rows=await db.query(`SELECT i.*,q.name AS queue_name,a.display_name AS agent_name FROM cc_interactions i LEFT JOIN cc_queues q ON q.id=i.queue_id LEFT JOIN cc_agents a ON a.id=i.agent_id WHERE i.tenant_id=$1${filter} ORDER BY i.priority DESC,i.created_at LIMIT 250`,params);res.json({interactions:rows.rows});}));
  app.post('/api/v1/contact-centre/interactions',authenticate,requirePermission('cc:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const {queueId,channel='voice',direction='inbound',customerName,customerAddress,subject,priority=3}=req.body||{};if(!['voice','sms','whatsapp','email','webchat'].includes(channel)||!['inbound','outbound'].includes(direction)||!Number.isInteger(priority)||priority<1||priority>5)return res.status(400).json({error:'validation_error'});if(queueId){const q=await db.query("SELECT id FROM cc_queues WHERE id=$1 AND tenant_id=$2 AND status='active'",[queueId,tenantId]);if(!q.rowCount)return res.status(404).json({error:'queue_not_found'});}const row=(await db.query(`INSERT INTO cc_interactions(tenant_id,queue_id,channel,direction,customer_name,customer_address,subject,priority,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,[tenantId,queueId||null,channel,direction,customerName||null,customerAddress||null,subject||null,priority,req.auth!.userId])).rows[0];await db.query(`INSERT INTO cc_interaction_events(tenant_id,interaction_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'created',$4::jsonb)`,[tenantId,row.id,req.auth!.userId,JSON.stringify({channel,direction})]);await writeAudit(db,req.auth!.userId,tenantId,'cc.interaction.create','cc_interaction',row.id,req);res.status(201).json({interaction:row});}));
  app.post('/api/v1/contact-centre/interactions/:id/assign',authenticate,requirePermission('cc:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const {agentId}=req.body||{};const agent=(await db.query("SELECT id FROM cc_agents WHERE id=$1 AND tenant_id=$2 AND presence='available'",[agentId,tenantId])).rows[0];if(!agent)return res.status(404).json({error:'available_agent_not_found'});const interaction=(await db.query('SELECT queue_id FROM cc_interactions WHERE id=$1 AND tenant_id=$2',[req.params.id,tenantId])).rows[0];if(!interaction)return res.status(404).json({error:'interaction_not_found'});if(interaction.queue_id){const membership=await db.query('SELECT 1 FROM cc_queue_agents WHERE queue_id=$1 AND agent_id=$2',[interaction.queue_id,agentId]);if(!membership.rowCount)return res.status(409).json({error:'agent_not_in_queue'});}const row=(await db.query(`UPDATE cc_interactions SET agent_id=$1,status='assigned',updated_at=now() WHERE id=$2 AND tenant_id=$3 AND status IN ('waiting','assigned') RETURNING *`,[agentId,req.params.id,tenantId])).rows[0];if(!row)return res.status(404).json({error:'interaction_not_assignable'});await db.query(`INSERT INTO cc_interaction_events(tenant_id,interaction_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'assigned',$4::jsonb)`,[tenantId,row.id,req.auth!.userId,JSON.stringify({agentId})]);await writeAudit(db,req.auth!.userId,tenantId,'cc.interaction.assign','cc_interaction',row.id,req);res.json({interaction:row});}));
  app.patch('/api/v1/contact-centre/interactions/:id',authenticate,requirePermission('cc:agent'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const {status,disposition,notes}=req.body||{};if(!['active','on_hold','wrap_up','completed','abandoned'].includes(status))return res.status(400).json({error:'validation_error',message:'Unsupported interaction status.'});const row=(await db.query(`UPDATE cc_interactions i SET status=$1,disposition=COALESCE($2,i.disposition),notes=COALESCE($3,i.notes),started_at=CASE WHEN $1='active' THEN COALESCE(i.started_at,now()) ELSE i.started_at END,ended_at=CASE WHEN $1 IN ('completed','abandoned') THEN now() ELSE i.ended_at END,updated_at=now() WHERE i.id=$4 AND i.tenant_id=$5 AND i.agent_id IN (SELECT id FROM cc_agents WHERE user_id=$6 AND tenant_id=$5) RETURNING i.*`,[status,disposition||null,notes||null,req.params.id,tenantId,req.auth!.userId])).rows[0];if(!row)return res.status(404).json({error:'assigned_interaction_not_found'});await db.query(`INSERT INTO cc_interaction_events(tenant_id,interaction_id,actor_user_id,event_type,details) VALUES($1,$2,$3,$4,$5::jsonb)`,[tenantId,row.id,req.auth!.userId,'status_changed',JSON.stringify({status,disposition:disposition||null})]);await writeAudit(db,req.auth!.userId,tenantId,'cc.interaction.update','cc_interaction',row.id,req);res.json({interaction:row});}));
  app.get('/api/v1/contact-centre/summary',authenticate,requirePermission('cc:read'),asyncRoute(async(req,res)=>{const tenantId=ensureCcTenant(req,res);if(!tenantId)return;const row=(await db.query(`SELECT COUNT(*) FILTER(WHERE status='waiting')::int AS waiting,COUNT(*) FILTER(WHERE status IN ('assigned','active','on_hold','wrap_up'))::int AS in_progress,COUNT(*) FILTER(WHERE status='completed')::int AS completed,COUNT(*) FILTER(WHERE status='abandoned')::int AS abandoned FROM cc_interactions WHERE tenant_id=$1 AND created_at>=date_trunc('day',now())`,[tenantId])).rows[0];const agents=(await db.query(`SELECT COUNT(*) FILTER(WHERE presence='available')::int AS available,COUNT(*) FILTER(WHERE presence='busy')::int AS busy FROM cc_agents WHERE tenant_id=$1`,[tenantId])).rows[0];res.json({today:row,agents});}));

  // M6 Voice broadcasting & TTS: consent-safe campaign orchestration with provider adapters.
  const ensureBroadcastTenant=(req:Request,res:express.Response)=>{ if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected'});return null;} return req.auth.tenantId; };
  const broadcastPhonePattern=/^\+?[1-9]\d{7,14}$/;
  const terminalAttemptStatuses=['completed','busy','no_answer','failed','cancelled','skipped'];
  app.get('/api/v1/voice/tts/providers',authenticate,requirePermission('voice:broadcast:read'),asyncRoute(async(_req,res)=>{ const rows=await db.query("SELECT id,code,name,adapter_type,status FROM tts_providers ORDER BY name"); res.json({providers:rows.rows}); }));
  app.get('/api/v1/voice/tts/assets',authenticate,requirePermission('voice:broadcast:read'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const rows=await db.query('SELECT id,provider_id,text_content,voice,language_code,format,status,provider_asset_id,storage_uri,duration_seconds,created_at FROM tts_assets WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100',[tenantId]); res.json({assets:rows.rows}); }));
  app.post('/api/v1/voice/tts/generate',authenticate,requirePermission('voice:tts:manage'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const text=String(req.body?.text||'').trim(); const voice=String(req.body?.voice||'default').trim(); const language=String(req.body?.languageCode||'en-GH').trim(); const format=String(req.body?.format||'wav'); if(text.length<1||text.length>5000||!voice||!['wav','mp3','ogg'].includes(format)) return res.status(400).json({error:'validation_error',message:'Text, voice and a supported audio format are required.'}); const provider=(await db.query("SELECT * FROM tts_providers WHERE code='mock-tts' AND status='active'")).rows[0]; if(!provider)return res.status(503).json({error:'provider_unavailable',message:'No active TTS provider is configured.'}); const asset=(await db.query(`INSERT INTO tts_assets(tenant_id,provider_id,text_content,voice,language_code,format,status,provider_asset_id,storage_uri,created_by) VALUES($1,$2,$3,$4,$5,$6,'ready',$7,$8,$9) RETURNING id,provider_id,text_content,voice,language_code,format,status,provider_asset_id,storage_uri,created_at`,[tenantId,provider.id,text,voice,language,format,`MOCK-TTS-${crypto.randomUUID().slice(0,18).toUpperCase()}`,`mock://tts/${crypto.randomUUID()}.${format}`,req.auth!.userId])).rows[0]; await writeAudit(db,req.auth!.userId,tenantId,'voice.tts.generate','tts_asset',asset.id,req); res.status(201).json({asset,message:'Mock TTS asset generated locally. No external TTS service was called.'}); }));
  app.get('/api/v1/voice/broadcasts',authenticate,requirePermission('voice:broadcast:read'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const rows=await db.query(`SELECT c.*,COALESCE(COUNT(a.id),0)::int AS attempt_count,COALESCE(COUNT(a.id) FILTER(WHERE a.status='answered'),0)::int AS live_answered FROM voice_broadcast_campaigns c LEFT JOIN voice_broadcast_attempts a ON a.campaign_id=c.id WHERE c.tenant_id=$1 GROUP BY c.id ORDER BY c.created_at DESC LIMIT 100`,[tenantId]); res.json({campaigns:rows.rows}); }));
  app.get('/api/v1/voice/broadcasts/:id/attempts',authenticate,requirePermission('voice:broadcast:read'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const rows=await db.query(`SELECT a.*,t.phone_number,t.full_name,t.consent_status FROM voice_broadcast_attempts a JOIN voice_broadcast_targets t ON t.id=a.target_id JOIN voice_broadcast_campaigns c ON c.id=a.campaign_id WHERE a.campaign_id=$1 AND c.tenant_id=$2 ORDER BY a.created_at DESC LIMIT 500`,[req.params.id,tenantId]); res.json({attempts:rows.rows}); }));
  app.post('/api/v1/voice/broadcasts',authenticate,requirePermission('voice:broadcast:manage'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const {name,description,messageText,fromNumber,voice='default',languageCode='en-GH',scheduledAt,maxAttempts=2,retryDelaySeconds=300,contactIds=[]}=req.body||{}; if(typeof name!=='string'||name.trim().length<2||typeof messageText!=='string'||messageText.trim().length<1||!broadcastPhonePattern.test(String(fromNumber||''))||!Array.isArray(contactIds)||!contactIds.length) return res.status(400).json({error:'validation_error',message:'Name, message, valid from number and at least one contact are required.'}); if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>5)return res.status(400).json({error:'validation_error',message:'maxAttempts must be between 1 and 5.'}); const client=await db.connect(); try { await client.query('BEGIN'); const contacts=(await client.query(`SELECT id,phone_number,full_name,consent_status,consent_source,updated_at FROM contacts WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND consent_status='opted_in'`,[tenantId,contactIds])).rows; if(!contacts.length){await client.query('ROLLBACK');return res.status(400).json({error:'no_consented_targets',message:'No selected contacts have active opt-in consent.'});} const provider=(await client.query("SELECT id FROM voice_providers WHERE code='mock' AND status IN ('active','degraded')")).rows[0]; if(!provider){await client.query('ROLLBACK');return res.status(503).json({error:'provider_unavailable'});} const campaign=(await client.query(`INSERT INTO voice_broadcast_campaigns(tenant_id,name,description,message_text,provider_id,tts_provider_id,from_number,voice,language_code,status,scheduled_at,max_attempts,retry_delay_seconds,total_targets,created_by) VALUES($1,$2,$3,$4,$5,(SELECT id FROM tts_providers WHERE code='mock-tts'),$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,[tenantId,name.trim(),description||null,messageText.trim(),provider.id,fromNumber,voice,languageCode,scheduledAt?'scheduled':'draft',scheduledAt?new Date(scheduledAt):null,maxAttempts,retryDelaySeconds,contacts.length,req.auth!.userId])).rows[0]; for(const c of contacts) await client.query(`INSERT INTO voice_broadcast_targets(campaign_id,tenant_id,contact_id,phone_number,full_name,consent_status,consent_source) VALUES($1,$2,$3,$4,$5,$6,$7)`,[campaign.id,tenantId,c.id,c.phone_number,c.full_name,c.consent_status,c.consent_source]); await writeAudit(client,req.auth!.userId,tenantId,'voice.broadcast.create','voice_broadcast_campaign',campaign.id,req); await client.query('COMMIT'); res.status(201).json({campaign,message:'Broadcast campaign created. It will not place real carrier calls in this release.'}); } catch(e:any){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'campaign_exists'});throw e;} finally{client.release();} }));
  app.post('/api/v1/voice/broadcasts/:id/tts',authenticate,requirePermission('voice:tts:manage'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const campaign=(await db.query('SELECT * FROM voice_broadcast_campaigns WHERE id=$1 AND tenant_id=$2',[req.params.id,tenantId])).rows[0]; if(!campaign)return res.status(404).json({error:'campaign_not_found'}); const provider=(await db.query("SELECT * FROM tts_providers WHERE code='mock-tts' AND status='active'")).rows[0]; const asset=(await db.query(`INSERT INTO tts_assets(tenant_id,provider_id,text_content,voice,language_code,format,status,provider_asset_id,storage_uri,created_by) VALUES($1,$2,$3,$4,$5,'wav','ready',$6,$7,$8) RETURNING *`,[tenantId,provider.id,campaign.message_text,campaign.voice,campaign.language_code,`MOCK-TTS-${crypto.randomUUID().slice(0,18).toUpperCase()}`,`mock://tts/${crypto.randomUUID()}.wav`,req.auth!.userId])).rows[0]; await db.query('UPDATE voice_broadcast_campaigns SET audio_asset_id=$1,updated_at=now() WHERE id=$2 AND tenant_id=$3',[asset.id,campaign.id,tenantId]); await writeAudit(db,req.auth!.userId,tenantId,'voice.broadcast.tts_generate','voice_broadcast_campaign',campaign.id,req); res.status(201).json({asset,message:'Mock TTS asset attached to campaign.'}); }));
  app.post('/api/v1/voice/broadcasts/:id/queue',authenticate,requirePermission('voice:broadcast:manage'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const client=await db.connect(); try { await client.query('BEGIN'); const campaign=(await client.query('SELECT * FROM voice_broadcast_campaigns WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[req.params.id,tenantId])).rows[0]; if(!campaign)return res.status(404).json({error:'campaign_not_found'}); if(!campaign.audio_asset_id)return res.status(400).json({error:'tts_required',message:'Generate and attach a TTS asset before queueing the broadcast.'}); if(!['draft','scheduled','paused'].includes(campaign.status))return res.status(409).json({error:'invalid_state',message:`Campaign cannot be queued from ${campaign.status}.`}); const targets=(await client.query(`SELECT t.* FROM voice_broadcast_targets t WHERE t.campaign_id=$1 AND t.consent_status='opted_in' AND NOT EXISTS(SELECT 1 FROM voice_broadcast_attempts a WHERE a.target_id=t.id)`,[campaign.id])).rows; for(const t of targets) await client.query(`INSERT INTO voice_broadcast_attempts(campaign_id,target_id,attempt_number,status) VALUES($1,$2,1,'queued') ON CONFLICT DO NOTHING`,[campaign.id,t.id]); await client.query(`UPDATE voice_broadcast_campaigns SET status='queued',queued_attempts=(SELECT COUNT(*) FROM voice_broadcast_attempts WHERE campaign_id=$1 AND status='queued'),updated_at=now() WHERE id=$1`,[campaign.id]); await writeAudit(client,req.auth!.userId,tenantId,'voice.broadcast.queue','voice_broadcast_campaign',campaign.id,req); await client.query('COMMIT'); res.json({queued:targets.length,message:'Broadcast queued for provider worker processing. No real calls were placed.'}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();} }));
  app.post('/api/v1/voice/broadcasts/:id/cancel',authenticate,requirePermission('voice:broadcast:manage'),asyncRoute(async(req,res)=>{ const tenantId=ensureBroadcastTenant(req,res); if(!tenantId)return; const row=(await db.query(`UPDATE voice_broadcast_campaigns SET status='cancelled',updated_at=now() WHERE id=$1 AND tenant_id=$2 AND status IN ('draft','scheduled','queued','paused') RETURNING *`,[req.params.id,tenantId])).rows[0]; if(!row)return res.status(404).json({error:'campaign_not_found_or_not_cancellable'}); await db.query("UPDATE voice_broadcast_attempts SET status='cancelled',updated_at=now() WHERE campaign_id=$1 AND status='queued'",[row.id]); await writeAudit(db,req.auth!.userId,tenantId,'voice.broadcast.cancel','voice_broadcast_campaign',row.id,req); res.json({campaign:row}); }));

  // M5 Voice infrastructure: SIP trunks, endpoints, routes and provider-backed call lifecycle.
  const ensureVoiceTenant=(req:Request,res:express.Response)=>{ if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected'});return null;} return req.auth.tenantId; };
  const voicePhonePattern=/^\+?[1-9]\d{7,14}$/;
  const getVoiceProvider=async(code:string)=> (await db.query("SELECT * FROM voice_providers WHERE code=$1 AND status IN ('active','degraded')",[code])).rows[0];

  app.get('/api/v1/voice/providers',authenticate,requirePermission('voice:read'),asyncRoute(async(_req,res)=>{
    const rows=await db.query("SELECT id,code,name,adapter_type,status FROM voice_providers ORDER BY name");
    res.json({providers:rows.rows});
  }));

  app.get('/api/v1/voice/trunks',authenticate,requirePermission('voice:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT t.id,t.name,t.host,t.port,t.transport,t.username,t.status,t.direction,t.max_concurrency,p.code AS provider_code,p.name AS provider_name
      FROM sip_trunks t JOIN voice_providers p ON p.id=t.provider_id WHERE t.tenant_id=$1 ORDER BY t.created_at DESC`,[tenantId]);
    res.json({trunks:rows.rows});
  }));

  app.post('/api/v1/voice/trunks',authenticate,requirePermission('voice:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const name=String(req.body?.name||'').trim(), host=String(req.body?.host||'').trim(), username=req.body?.username?String(req.body.username).trim():null;
    const providerCode=String(req.body?.providerCode||'mock'); const port=Number(req.body?.port||5060); const transport=String(req.body?.transport||'udp');
    const direction=String(req.body?.direction||'both'); const maxConcurrency=Number(req.body?.maxConcurrency||10);
    if(name.length<2||name.length>120||!host||!Number.isInteger(port)||port<1||port>65535||!['udp','tcp','tls'].includes(transport)||!['inbound','outbound','both'].includes(direction)||!Number.isInteger(maxConcurrency)||maxConcurrency<1||maxConcurrency>1000)
      return res.status(400).json({error:'validation_error',message:'Provide valid trunk name, host, port, transport, direction and concurrency.'});
    const provider=await getVoiceProvider(providerCode); if(!provider)return res.status(409).json({error:'provider_unavailable'});
    try {
      const row=(await db.query(`INSERT INTO sip_trunks(tenant_id,provider_id,name,host,port,transport,username,credential_ciphertext,status,direction,max_concurrency,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11) RETURNING id,name,host,port,transport,username,status,direction,max_concurrency,provider_id`,
        [tenantId,provider.id,name,host,port,transport,username,req.body?.credential?String(req.body.credential):null,direction,maxConcurrency,req.auth!.userId])).rows[0];
      await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'voice.trunk.create','sip_trunk',$3,$4,$5)`,[tenantId,req.auth!.userId,row.id,req.ip,req.get('user-agent')||null]);
      res.status(201).json({trunk:row});
    } catch(e:any){if(e.code==='23505')return res.status(409).json({error:'trunk_exists',message:'A trunk with that name already exists.'});throw e;}
  }));

  app.post('/api/v1/voice/trunks/:id/activate',authenticate,requirePermission('voice:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const row=(await db.query(`UPDATE sip_trunks SET status='active',updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING id,name,status`,[req.params.id,tenantId])).rows[0];
    if(!row)return res.status(404).json({error:'trunk_not_found'});
    await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'voice.trunk.activate','sip_trunk',$3,$4,$5)`,[tenantId,req.auth!.userId,row.id,req.ip,req.get('user-agent')||null]);
    res.json({trunk:row,message:'Trunk activated in the application. This does not establish carrier interconnection.'});
  }));

  app.get('/api/v1/voice/endpoints',authenticate,requirePermission('voice:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT e.id,e.extension,e.display_name,e.auth_username,e.status,e.last_registered_at,t.name AS trunk_name
      FROM sip_endpoints e LEFT JOIN sip_trunks t ON t.id=e.trunk_id WHERE e.tenant_id=$1 ORDER BY e.extension`,[tenantId]);
    res.json({endpoints:rows.rows});
  }));

  app.post('/api/v1/voice/endpoints',authenticate,requirePermission('voice:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const extension=String(req.body?.extension||'').trim(), displayName=String(req.body?.displayName||'').trim(), username=String(req.body?.authUsername||extension).trim();
    const trunkId=req.body?.trunkId?String(req.body.trunkId):null;
    if(!/^[0-9]{2,12}$/.test(extension)||displayName.length<2||displayName.length>120||username.length<2||username.length>120)return res.status(400).json({error:'validation_error',message:'Provide a valid extension, display name and authentication username.'});
    if(trunkId){const owned=await db.query('SELECT id FROM sip_trunks WHERE id=$1 AND tenant_id=$2',[trunkId,tenantId]);if(!owned.rowCount)return res.status(404).json({error:'trunk_not_found'});}
    try { const row=(await db.query(`INSERT INTO sip_endpoints(tenant_id,trunk_id,extension,display_name,auth_username,auth_secret_ciphertext,status,created_by) VALUES($1,$2,$3,$4,$5,$6,'inactive',$7) RETURNING id,extension,display_name,auth_username,status,trunk_id`,[tenantId,trunkId,extension,displayName,username,req.body?.secret?String(req.body.secret):null,req.auth!.userId])).rows[0]; await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'voice.endpoint.create','sip_endpoint',$3,$4,$5)`,[tenantId,req.auth!.userId,row.id,req.ip,req.get('user-agent')||null]); res.status(201).json({endpoint:row}); } catch(e:any){if(e.code==='23505')return res.status(409).json({error:'endpoint_exists',message:'That extension or authentication username already exists.'});throw e;}
  }));

  app.get('/api/v1/voice/routes',authenticate,requirePermission('voice:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const rows=await db.query('SELECT * FROM voice_routes WHERE tenant_id=$1 ORDER BY priority,name',[tenantId]); res.json({routes:rows.rows});
  }));

  app.post('/api/v1/voice/routes',authenticate,requirePermission('voice:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const name=String(req.body?.name||'').trim(), direction=String(req.body?.direction||''), pattern=String(req.body?.pattern||'').trim(), destination=String(req.body?.destination||'').trim(); const priority=Number(req.body?.priority||100);
    if(name.length<2||name.length>120||!['inbound','outbound'].includes(direction)||!pattern||!destination||!Number.isInteger(priority)||priority<1)return res.status(400).json({error:'validation_error',message:'Provide valid route name, direction, pattern, destination and priority.'});
    const row=(await db.query(`INSERT INTO voice_routes(tenant_id,name,direction,pattern,destination,priority,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[tenantId,name,direction,pattern,destination,priority,req.auth!.userId])).rows[0];
    res.status(201).json({route:row});
  }));

  app.get('/api/v1/voice/calls',authenticate,requirePermission('voice:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT c.id,c.direction,c.from_number,c.to_number,c.status,c.provider_call_id,c.failure_code,c.failure_reason,c.started_at,c.answered_at,c.ended_at,c.duration_seconds,p.code AS provider_code,t.name AS trunk_name,e.extension
      FROM voice_calls c LEFT JOIN voice_providers p ON p.id=c.provider_id LEFT JOIN sip_trunks t ON t.id=c.trunk_id LEFT JOIN sip_endpoints e ON e.id=c.endpoint_id WHERE c.tenant_id=$1 ORDER BY c.created_at DESC LIMIT 200`,[tenantId]);
    res.json({calls:rows.rows});
  }));

  app.post('/api/v1/voice/calls/test',authenticate,requirePermission('voice:call'),asyncRoute(async(req,res)=>{
    const tenantId=ensureVoiceTenant(req,res); if(!tenantId)return;
    const fromNumber=String(req.body?.fromNumber||'').trim(), toNumber=String(req.body?.toNumber||'').trim();
    const direction=String(req.body?.direction||'outbound'); const providerCode=String(req.body?.providerCode||'mock');
    if(!voicePhonePattern.test(fromNumber)||!voicePhonePattern.test(toNumber)||direction!=='outbound')return res.status(400).json({error:'validation_error',message:'Test calls require valid international numbers and outbound direction.'});
    const provider=await getVoiceProvider(providerCode); if(!provider)return res.status(409).json({error:'provider_unavailable'});
    const client=await db.connect();
    try { await client.query('BEGIN'); const call=(await client.query(`INSERT INTO voice_calls(tenant_id,provider_id,direction,from_number,to_number,status,created_by) VALUES($1,$2,'outbound',$3,$4,'routing',$5) RETURNING *`,[tenantId,provider.id,fromNumber,toNumber,req.auth!.userId])).rows[0]; const providerCallId=`MOCK-${crypto.randomUUID().slice(0,18).toUpperCase()}`; await client.query(`UPDATE voice_calls SET status='ringing',provider_call_id=$2,started_at=now(),updated_at=now() WHERE id=$1`,[call.id,providerCallId]); await client.query(`INSERT INTO voice_call_events(call_id,provider_id,event_type,provider_event_id,payload) VALUES($1,$2,'ringing',$3,$4)`,[call.id,provider.id,providerCallId,{mock:true}]); await writeAudit(client,req.auth!.userId,tenantId,'voice.call.test','voice_call',call.id,req); await client.query('COMMIT'); const updated=(await db.query('SELECT * FROM voice_calls WHERE id=$1',[call.id])).rows[0]; res.status(201).json({call:updated,message:'Mock call created. No real carrier call was placed.'}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  app.post('/api/v1/voice/providers/:code/webhook',asyncRoute(async(req,res)=>{
    const provider=await getVoiceProvider(req.params.code); if(!provider)return res.status(404).json({error:'provider_not_found'});
    const providerCallId=String(req.body?.providerCallId||'').trim(), eventType=String(req.body?.eventType||'').trim();
    const allowed=new Set(['ringing','answered','completed','failed','busy','no_answer','cancelled']); if(!providerCallId||!allowed.has(eventType))return res.status(400).json({error:'validation_error',message:'providerCallId and a supported call event are required.'});
    const client=await db.connect();
    try { await client.query('BEGIN'); const call=(await client.query('SELECT * FROM voice_calls WHERE provider_id=$1 AND provider_call_id=$2 FOR UPDATE',[provider.id,providerCallId])).rows[0]; if(!call){await client.query('ROLLBACK');return res.status(404).json({error:'call_not_found'});} const nextStatus=eventType; const updates=eventType==='answered'?`status='answered',answered_at=COALESCE(answered_at,now()),updated_at=now()`:['completed','failed','busy','no_answer','cancelled'].includes(eventType)?`status=$2,ended_at=COALESCE(ended_at,now()),duration_seconds=CASE WHEN started_at IS NOT NULL THEN GREATEST(0,EXTRACT(EPOCH FROM (COALESCE(ended_at,now())-started_at))::int) ELSE duration_seconds END,updated_at=now()`:`status=$2,updated_at=now()`; if(eventType==='answered') await client.query(`UPDATE voice_calls SET ${updates} WHERE id=$1`,[call.id]); else await client.query(`UPDATE voice_calls SET ${updates} WHERE id=$1`,[call.id,nextStatus]); await client.query(`INSERT INTO voice_call_events(call_id,provider_id,event_type,provider_event_id,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[call.id,provider.id,eventType,req.body?.providerEventId||null,req.body]); await client.query('COMMIT'); res.json({received:true}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  app.get('/api/v1/tenant',authenticate,requirePermission('tenant:read'),asyncRoute(async(req,res)=>{
    if(!req.auth!.tenantId) return res.status(400).json({error:'organisation_not_selected'});
    const tenant=await db.query('SELECT id,display_name,legal_name,slug,status,country_code,created_at FROM tenants WHERE id=$1',[req.auth!.tenantId]);
    res.json({organisation:tenant.rows[0]||null});
  }));
  app.get('/api/v1/tenant/members',authenticate,requirePermission('members:read'),asyncRoute(async(req,res)=>{
    const rows=await db.query(`SELECT u.id,u.email,u.full_name,m.status,r.code AS role,m.created_at
      FROM tenant_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
      WHERE m.tenant_id=$1 ORDER BY m.created_at`,[req.auth!.tenantId]);
    res.json({members:rows.rows});
  }));
  app.post('/api/v1/tenant/members',authenticate,requirePermission('members:manage'),asyncRoute(async(req,res)=>{
    const email=req.body?.email;
    const roleCode=req.body?.role;
    if(typeof email!=='string'||!emailPattern.test(email)||!['tenant_admin','developer','analyst'].includes(roleCode))
      return res.status(400).json({error:'validation_error',message:'Provide a valid existing user email and role: tenant_admin, developer or analyst.'});
    if(!req.auth!.tenantId) return res.status(400).json({error:'organisation_not_selected'});
    const user=await db.query("SELECT id,email FROM users WHERE lower(email)=lower($1) AND status='active'",[email.trim()]);
    if(!user.rowCount) return res.status(404).json({error:'user_not_found',message:'The user must register before membership is assigned.'});
    const role=await db.query('SELECT id FROM roles WHERE code=$1',[roleCode]);
    try{
      const member=await db.query(`INSERT INTO tenant_memberships(tenant_id,user_id,role_id,status)
        VALUES($1,$2,$3,'active') RETURNING id,user_id,status,created_at`,
        [req.auth!.tenantId,user.rows[0].id,role.rows[0].id]);
      await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent)
        VALUES($1,$2,'membership.create','membership',$3,$4,$5)`,
        [req.auth!.tenantId,req.auth!.userId,member.rows[0].id,req.ip,req.get('user-agent')||null]);
      res.status(201).json({membership:{...member.rows[0],email:user.rows[0].email,role:roleCode}});
    }catch(e:any){if(e.code==='23505')return res.status(409).json({error:'membership_exists',message:'The user already has a membership in this organisation.'});throw e;}
  }));
  app.patch('/api/v1/tenant/members/:userId',authenticate,requirePermission('members:manage'),asyncRoute(async(req,res)=>{
    const roleCode=req.body?.role;
    const status=req.body?.status;
    if((roleCode!==undefined&&!['tenant_admin','developer','analyst'].includes(roleCode))||
       (status!==undefined&&!['active','suspended','revoked'].includes(status))||
       (roleCode===undefined&&status===undefined))
      return res.status(400).json({error:'validation_error',message:'Supply an allowed role and/or membership status.'});
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      const membership=await client.query('SELECT id FROM tenant_memberships WHERE tenant_id=$1 AND user_id=$2 FOR UPDATE',[req.auth!.tenantId,req.params.userId]);
      if(!membership.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'membership_not_found'});}
      let roleId:any=null;
      if(roleCode){const role=await client.query('SELECT id FROM roles WHERE code=$1',[roleCode]);roleId=role.rows[0].id;}
      const updated=await client.query(`UPDATE tenant_memberships SET role_id=COALESCE($3,role_id),status=COALESCE($4,status)
        WHERE tenant_id=$1 AND user_id=$2 RETURNING id,user_id,role_id,status`,
        [req.auth!.tenantId,req.params.userId,roleId,status||null]);
      await client.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent)
        VALUES($1,$2,'membership.update','membership',$3,$4,$5)`,
        [req.auth!.tenantId,req.auth!.userId,updated.rows[0].id,req.ip,req.get('user-agent')||null]);
      await client.query('COMMIT');
      res.json({membership:updated.rows[0]});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }));


  // M4 SMS engine: tenant-scoped contacts, sender IDs, campaigns and provider lifecycle.
  const smsPhonePattern=/^\+?[1-9]\d{7,14}$/;
  const getSmsProvider=async(code:string='mock')=>{
    const row=(await db.query("SELECT * FROM sms_providers WHERE code=$1 AND status IN ('active','degraded')",[code])).rows[0];
    return row||null;
  };
  const ensureSmsTenant=(req:express.Request,res:express.Response)=>{
    if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected',message:'Select an organisation before using SMS services.'});return null;}
    return req.auth.tenantId;
  };

  app.get('/api/v1/sms/providers',authenticate,requirePermission('sms:read'),asyncRoute(async(_req,res)=>{
    const rows=await db.query("SELECT id,code,name,adapter_type,status FROM sms_providers ORDER BY name");
    res.json({providers:rows.rows});
  }));

  app.get('/api/v1/sms/sender-ids',authenticate,requirePermission('sender_ids:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT s.*,p.code AS provider_code FROM sender_ids s LEFT JOIN sms_providers p ON p.id=s.provider_id WHERE s.tenant_id=$1 ORDER BY s.created_at DESC`,[tenantId]);
    res.json({senderIds:rows.rows});
  }));
  app.post('/api/v1/sms/sender-ids',authenticate,requirePermission('sender_ids:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const sender=String(req.body?.sender||'').trim(); const purpose=req.body?.purpose?String(req.body.purpose).trim():null;
    if(!/^[A-Za-z0-9][A-Za-z0-9 _-]{2,10}$/.test(sender)) return res.status(400).json({error:'validation_error',message:'Sender ID must be 3 to 11 characters and contain only letters, numbers, spaces, underscores or hyphens.'});
    try {
      const row=(await db.query(`INSERT INTO sender_ids(tenant_id,sender,purpose,status,created_by) VALUES($1,$2,$3,'draft',$4) RETURNING *`,[tenantId,sender,purpose,req.auth!.userId])).rows[0];
      await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'sms.sender_id.create','sender_id',$3,$4,$5)`,[tenantId,req.auth!.userId,row.id,req.ip,req.get('user-agent')||null]);
      res.status(201).json({senderId:row});
    } catch(e:any){if(e.code==='23505')return res.status(409).json({error:'sender_exists',message:'That sender ID already exists for this organisation.'});throw e;}
  }));
  app.post('/api/v1/sms/sender-ids/:id/submit',authenticate,requirePermission('sender_ids:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const row=(await db.query(`UPDATE sender_ids SET status='submitted',submitted_at=now(),updated_at=now() WHERE id=$1 AND tenant_id=$2 AND status IN ('draft','rejected') RETURNING *`,[req.params.id,tenantId])).rows[0];
    if(!row)return res.status(404).json({error:'sender_id_not_found_or_not_submittable'});
    await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'sms.sender_id.submit','sender_id',$3,$4,$5)`,[tenantId,req.auth!.userId,row.id,req.ip,req.get('user-agent')||null]);
    res.json({senderId:row,message:'Sender ID submitted for review. Approval is not automatic.'});
  }));

  app.post('/api/v1/admin/sms/sender-ids/:id/review',authenticate,asyncRoute(async(req,res)=>{
    if(!req.auth?.isPlatformOwner)return res.status(403).json({error:'forbidden',message:'Platform Owner access required.'});
    const status=String(req.body?.status||''); const reason=req.body?.reason?String(req.body.reason):null;
    if(!['approved','rejected','suspended','under_review'].includes(status))return res.status(400).json({error:'validation_error',message:'Invalid review status.'});
    const row=(await db.query(`UPDATE sender_ids SET status=$1,rejection_reason=$2,approved_at=CASE WHEN $1='approved' THEN now() ELSE approved_at END,updated_at=now() WHERE id=$3 RETURNING *`,[status,reason,req.params.id])).rows[0];
    if(!row)return res.status(404).json({error:'sender_id_not_found'});
    await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'sms.sender_id.review','sender_id',$3,$4,$5)`,[row.tenant_id,req.auth.userId,row.id,req.ip,req.get('user-agent')||null]);
    res.json({senderId:row});
  }));

  app.get('/api/v1/sms/contacts',authenticate,requirePermission('sms:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const q=typeof req.query.q==='string'?req.query.q.trim():''; const limit=Math.min(Math.max(Number(req.query.limit)||50,1),100);
    const rows=await db.query(`SELECT * FROM contacts WHERE tenant_id=$1 AND ($2='' OR phone_number ILIKE '%'||$2||'%' OR COALESCE(full_name,'') ILIKE '%'||$2||'%') ORDER BY created_at DESC LIMIT $3`,[tenantId,q,limit]);
    res.json({contacts:rows.rows});
  }));
  app.post('/api/v1/sms/contacts',authenticate,requirePermission('sms:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const phone=String(req.body?.phoneNumber||'').trim(); const fullName=req.body?.fullName?String(req.body.fullName).trim():null;
    const consentStatus=req.body?.consentStatus||'unknown';
    if(!smsPhonePattern.test(phone))return res.status(400).json({error:'validation_error',message:'Provide a valid international phone number.'});
    if(!['unknown','opted_in','opted_out'].includes(consentStatus))return res.status(400).json({error:'validation_error',message:'Invalid consent status.'});
    try { const row=(await db.query(`INSERT INTO contacts(tenant_id,phone_number,full_name,email,custom_fields,consent_status,consent_source,consented_at,opted_out_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,[tenantId,phone,fullName,req.body?.email||null,req.body?.customFields||{},consentStatus,req.body?.consentSource||null,consentStatus==='opted_in'?new Date():null,consentStatus==='opted_out'?new Date():null,req.auth!.userId])).rows[0]; res.status(201).json({contact:row}); }
    catch(e:any){if(e.code==='23505')return res.status(409).json({error:'contact_exists',message:'That phone number already exists in this organisation.'});throw e;}
  }));
  app.post('/api/v1/sms/contacts/import',authenticate,requirePermission('sms:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    if(!Array.isArray(req.body?.contacts)||req.body.contacts.length>5000)return res.status(400).json({error:'validation_error',message:'contacts must be an array of at most 5000 records.'});
    const client=await db.connect(); let created=0,duplicates=0,invalid=0;
    try { await client.query('BEGIN'); for(const item of req.body.contacts){const phone=String(item?.phoneNumber||'').trim(); if(!smsPhonePattern.test(phone)){invalid++;continue;} const r=await client.query(`INSERT INTO contacts(tenant_id,phone_number,full_name,email,custom_fields,consent_status,consent_source,consented_at,opted_out_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (tenant_id,phone_number) DO NOTHING RETURNING id`,[tenantId,phone,item?.fullName||null,item?.email||null,item?.customFields||{},item?.consentStatus||'unknown',item?.consentSource||null,(item?.consentStatus==='opted_in'?new Date():null),(item?.consentStatus==='opted_out'?new Date():null),req.auth!.userId]); if(r.rowCount)created++;else duplicates++;} await client.query('COMMIT'); res.status(201).json({created,duplicates,invalid,total:req.body.contacts.length}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  app.get('/api/v1/sms/campaigns',authenticate,requirePermission('sms:read'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT c.*,s.sender AS sender_id,sp.code AS provider_code,
      COUNT(m.id)::int AS message_count,COUNT(m.id) FILTER (WHERE m.status='delivered')::int AS delivered_count,
      COUNT(m.id) FILTER (WHERE m.status='failed')::int AS failed_count
      FROM sms_campaigns c LEFT JOIN sender_ids s ON s.id=c.sender_id_id LEFT JOIN sms_providers sp ON sp.id=c.provider_id LEFT JOIN sms_messages m ON m.campaign_id=c.id
      WHERE c.tenant_id=$1 GROUP BY c.id,s.sender,sp.code ORDER BY c.created_at DESC LIMIT 100`,[tenantId]);
    res.json({campaigns:rows.rows});
  }));
  app.post('/api/v1/sms/campaigns',authenticate,requirePermission('sms:manage'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const name=String(req.body?.name||'').trim(); const message=String(req.body?.message||''); const senderId=String(req.body?.senderId||''); const contacts=Array.isArray(req.body?.contactIds)?req.body.contactIds:[];
    if(name.length<2||name.length>160||!message.trim()||message.length>1600||!senderId||!contacts.length)return res.status(400).json({error:'validation_error',message:'Campaign name, message, approved sender ID and at least one contact are required.'});
    const sender=(await db.query(`SELECT * FROM sender_ids WHERE id=$1 AND tenant_id=$2`,[senderId,tenantId])).rows[0];
    if(!sender)return res.status(404).json({error:'sender_id_not_found'});
    if(sender.status!=='approved')return res.status(409).json({error:'sender_id_not_approved',message:'Only approved sender IDs may be used for an SMS campaign.'});
    if(contacts.length>5000)return res.status(400).json({error:'too_many_recipients'});
    const provider=await getSmsProvider(String(req.body?.providerCode||'mock')); if(!provider)return res.status(409).json({error:'provider_unavailable',message:'No active SMS provider adapter is available.'});
    const client=await db.connect();
    try { await client.query('BEGIN'); const valid=(await client.query(`SELECT id,phone_number FROM contacts WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND consent_status<>'opted_out'`,[tenantId,contacts])).rows; if(!valid.length){await client.query('ROLLBACK');return res.status(400).json({error:'no_eligible_contacts'});} const campaign=(await client.query(`INSERT INTO sms_campaigns(tenant_id,name,message,sender_id_id,provider_id,status,total_recipients,scheduled_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,[tenantId,name,message,sender.id,provider.id,req.body?.scheduledAt?'scheduled':'draft',valid.length,req.body?.scheduledAt||null,req.auth!.userId])).rows[0]; for(const c of valid) await client.query(`INSERT INTO sms_campaign_recipients(campaign_id,contact_id,phone_number,variables) VALUES($1,$2,$3,$4)`,[campaign.id,c.id,c.phone_number,{}]); await writeAudit(client,req.auth!.userId,tenantId,'sms.campaign.create','sms_campaign',campaign.id,req); await client.query('COMMIT'); res.status(201).json({campaign,eligibleRecipients:valid.length}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  app.post('/api/v1/sms/campaigns/:id/send',authenticate,requirePermission('sms:send'),asyncRoute(async(req,res)=>{
    const tenantId=ensureSmsTenant(req,res); if(!tenantId)return;
    const client=await db.connect();
    try { await client.query('BEGIN'); const campaign=(await client.query(`SELECT c.*,s.sender AS sender,sp.code AS provider_code FROM sms_campaigns c JOIN sender_ids s ON s.id=c.sender_id_id JOIN sms_providers sp ON sp.id=c.provider_id WHERE c.id=$1 AND c.tenant_id=$2 FOR UPDATE`,[req.params.id,tenantId])).rows[0]; if(!campaign){await client.query('ROLLBACK');return res.status(404).json({error:'campaign_not_found'});} if(campaign.status!=='draft'&&campaign.status!=='scheduled'){await client.query('ROLLBACK');return res.status(409).json({error:'campaign_not_sendable',message:'Only draft or scheduled campaigns can be queued.'});} const provider=await getSmsProvider(campaign.provider_code); if(!provider){await client.query('ROLLBACK');return res.status(409).json({error:'provider_unavailable'});} const recipients=(await client.query(`SELECT r.*,c.consent_status FROM sms_campaign_recipients r LEFT JOIN contacts c ON c.id=r.contact_id WHERE r.campaign_id=$1`,[campaign.id])).rows; if(!recipients.length){await client.query('ROLLBACK');return res.status(400).json({error:'no_recipients'});} let queued=0,skipped=0; for(const r of recipients){if(r.consent_status==='opted_out'){skipped++;continue;} const msgId=crypto.randomUUID(); await client.query(`INSERT INTO sms_messages(id,tenant_id,campaign_id,provider_id,contact_id,phone_number,sender,body,status,queued_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued',now())`,[msgId,tenantId,campaign.id,provider.id,r.contact_id,r.phone_number,campaign.sender,campaign.message]); queued++;} await client.query(`UPDATE sms_campaigns SET status='queued',started_at=COALESCE(started_at,now()),updated_at=now() WHERE id=$1`,[campaign.id]); await writeAudit(client,req.auth!.userId,tenantId,'sms.campaign.queue','sms_campaign',campaign.id,req); await client.query('COMMIT'); res.json({campaignId:campaign.id,status:'queued',queued,skipped,provider:provider.code,message:'Messages are queued. Delivery is not claimed until provider delivery receipts are received.'}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  app.get('/api/v1/sms/campaigns/:id/messages',authenticate,requirePermission('sms:read'),asyncRoute(async(req,res)=>{ const tenantId=ensureSmsTenant(req,res); if(!tenantId)return; const rows=await db.query(`SELECT m.id,m.phone_number,m.sender,m.status,m.provider_message_id,m.error_code,m.queued_at,m.submitted_at,m.delivered_at,m.failed_at,m.created_at FROM sms_messages m WHERE m.campaign_id=$1 AND m.tenant_id=$2 ORDER BY m.created_at DESC LIMIT 500`,[req.params.id,tenantId]); res.json({messages:rows.rows}); }));

  // Provider webhook lifecycle. The mock endpoint is local-only; real adapters must validate provider signatures before calling this service.
  app.post('/api/v1/webhooks/sms/:providerCode',asyncRoute(async(req,res)=>{
    const provider=(await db.query('SELECT * FROM sms_providers WHERE code=$1 AND status IN (\'active\',\'degraded\')',[req.params.providerCode])).rows[0];
    if(!provider)return res.status(404).json({error:'provider_not_found'});
    const providerMessageId=String(req.body?.providerMessageId||''); const status=String(req.body?.status||'');
    if(!providerMessageId||!['accepted','delivered','failed','expired'].includes(status))return res.status(400).json({error:'invalid_receipt'});
    const client=await db.connect(); try { await client.query('BEGIN'); const msg=(await client.query(`SELECT * FROM sms_messages WHERE provider_id=$1 AND provider_message_id=$2 FOR UPDATE`,[provider.id,providerMessageId])).rows[0]; if(!msg){await client.query('ROLLBACK');return res.status(404).json({error:'message_not_found'});} await client.query(`INSERT INTO sms_delivery_receipts(message_id,provider_id,provider_message_id,status,error_code,raw_payload) VALUES($1,$2,$3,$4,$5,$6)`,[msg.id,provider.id,providerMessageId,status,req.body?.errorCode||null,req.body||{}]); const timeField=status==='delivered'?'delivered_at':status==='failed'?'failed_at':null; if(timeField) await client.query(`UPDATE sms_messages SET status=$1,${timeField}=now(),updated_at=now(),error_code=$2,provider_status=$1 WHERE id=$3`,[status,req.body?.errorCode||null,msg.id]); else await client.query(`UPDATE sms_messages SET status=$1,updated_at=now(),provider_status=$1 WHERE id=$2`,[status,msg.id]); await client.query(`UPDATE sms_campaigns c SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM sms_messages m WHERE m.campaign_id=c.id AND m.status IN ('queued','submitted','accepted')) THEN 'completed' ELSE c.status END,completed_at=CASE WHEN NOT EXISTS(SELECT 1 FROM sms_messages m WHERE m.campaign_id=c.id AND m.status IN ('queued','submitted','accepted')) THEN now() ELSE c.completed_at END,updated_at=now() WHERE c.id=$1`,[msg.campaign_id]); await client.query('COMMIT'); res.json({received:true}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();}
  }));

  app.post('/api/v1/sms/messages/:id/mock-submit',authenticate,requirePermission('sms:send'),asyncRoute(async(req,res)=>{ const tenantId=ensureSmsTenant(req,res); if(!tenantId)return; const client=await db.connect(); try { await client.query('BEGIN'); const msg=(await client.query(`SELECT * FROM sms_messages WHERE id=$1 AND tenant_id=$2 FOR UPDATE`,[req.params.id,tenantId])).rows[0]; if(!msg){await client.query('ROLLBACK');return res.status(404).json({error:'message_not_found'});} if(msg.provider_id!==(await getSmsProvider('mock'))?.id){await client.query('ROLLBACK');return res.status(409).json({error:'not_mock_provider'});} const providerMessageId=`MOCK-${crypto.randomUUID().slice(0,18).toUpperCase()}`; await client.query(`UPDATE sms_messages SET status='accepted',provider_message_id=$1,submitted_at=now(),updated_at=now(),provider_status='accepted',provider_response=$2 WHERE id=$3`,[providerMessageId,{provider:'mock',accepted:true} ,msg.id]); await client.query('COMMIT'); res.json({messageId:msg.id,status:'accepted',providerMessageId,message:'Mock provider accepted the message. It is not marked delivered until a delivery receipt is processed.'}); } catch(e){await client.query('ROLLBACK');throw e;} finally{client.release();} }));

  // M3 wallet, billing, pricing and usage
  const requireTenant=(req:express.Request,res:express.Response)=>{
    if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected',message:'Select an organisation before using billing services.'});return null;}
    return req.auth.tenantId;
  };
  const walletBalance=async(dbx:Pool|any,tenantId:string)=>{
    const row=(await dbx.query(`SELECT w.id,w.currency,w.status,w.low_balance_threshold,
      COALESCE(SUM(jl.credit-jl.debit),0)::numeric(18,2) AS balance
      FROM wallets w JOIN journal_lines jl ON jl.ledger_account_id=w.ledger_account_id
      WHERE w.tenant_id=$1 GROUP BY w.id,w.currency,w.status,w.low_balance_threshold`,[tenantId])).rows[0];
    if(row) return row;
    const created=(await dbx.query(`SELECT w.id,w.currency,w.status,w.low_balance_threshold,0::numeric(18,2) AS balance
      FROM wallets w WHERE w.tenant_id=$1`,[tenantId])).rows[0];
    return created||null;
  };

  app.get('/api/v1/wallet',authenticate,requirePermission('wallet:read'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const wallet=await walletBalance(db,tenantId);
    if(!wallet)return res.status(404).json({error:'wallet_not_found'});
    res.json({wallet});
  }));

  app.get('/api/v1/wallet/transactions',authenticate,requirePermission('wallet:read'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT je.id,je.reference,je.entry_type,je.description,je.created_at,
      COALESCE(SUM(jl.credit-jl.debit),0)::numeric(18,2) AS amount
      FROM journal_entries je JOIN journal_lines jl ON jl.journal_entry_id=je.id
      JOIN ledger_accounts la ON la.id=jl.ledger_account_id
      WHERE je.tenant_id=$1 AND la.code='CUSTOMER_WALLET'
      GROUP BY je.id ORDER BY je.created_at DESC LIMIT 100`,[tenantId]);
    res.json({transactions:rows.rows});
  }));

  app.post('/api/v1/payments',authenticate,requirePermission('billing:manage'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const amount=Number(req.body?.amount); const provider=String(req.body?.provider||''); const idempotency=String(req.get('Idempotency-Key')||req.body?.idempotencyKey||'');
    if(!Number.isFinite(amount)||amount<=0||amount>100000000) return res.status(400).json({error:'validation_error',message:'Payment amount must be greater than zero.'});
    if(!provider||provider.length>80) return res.status(400).json({error:'validation_error',message:'Payment provider is required.'});
    if(!idempotency||idempotency.length<8||idempotency.length>120) return res.status(400).json({error:'idempotency_required',message:'Provide a unique Idempotency-Key.'});
    const existing=await db.query('SELECT * FROM payments WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,idempotency]);
    if(existing.rowCount) return res.status(200).json({payment:existing.rows[0],replayed:true});
    const wallet=await db.query('SELECT id,currency FROM wallets WHERE tenant_id=$1 AND status=\'active\'',[tenantId]);
    if(!wallet.rowCount)return res.status(404).json({error:'wallet_not_found'});
    const reference=`PAY-${crypto.randomUUID().slice(0,18).toUpperCase()}`;
    const payment=(await db.query(`INSERT INTO payments(tenant_id,wallet_id,reference,provider,amount,currency,status,idempotency_key,created_by)
      VALUES($1,$2,$3,$4,$5,$6,'pending',$7,$8) RETURNING *`,[tenantId,wallet.rows[0].id,reference,provider,amount,wallet.rows[0].currency,idempotency,req.auth!.userId])).rows[0];
    await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent,metadata)
      VALUES($1,$2,'billing.payment_intent.create','payment',$3,$4,$5,$6)`,[tenantId,req.auth!.userId,payment.id,req.ip,req.get('user-agent')||null,{provider,amount}]);
    res.status(201).json({payment,message:'Payment intent created. No funds are credited until an approved gateway/provider confirms the payment and reconciliation is completed.'});
  }));

  app.post('/api/v1/payments/:id/reconcile',authenticate,requirePermission('billing:manage'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const providerReference=String(req.body?.providerReference||''); const amount=Number(req.body?.amount);
    if(!providerReference||!Number.isFinite(amount)||amount<=0) return res.status(400).json({error:'validation_error',message:'Provider reference and positive amount are required.'});
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      const payment=(await client.query(`SELECT p.*,w.ledger_account_id FROM payments p JOIN wallets w ON w.id=p.wallet_id
        WHERE p.id=$1 AND p.tenant_id=$2 FOR UPDATE`,[req.params.id,tenantId])).rows[0];
      if(!payment){await client.query('ROLLBACK');return res.status(404).json({error:'payment_not_found'});}
      if(payment.status==='succeeded'){await client.query('ROLLBACK');return res.status(409).json({error:'payment_already_reconciled'});}
      const duplicate=await client.query('SELECT id FROM payment_reconciliations WHERE provider_reference=$1 AND status=\'matched\'',[providerReference]);
      if(duplicate.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'provider_reference_reused'});}
      const matched=Number(payment.amount)===amount && payment.currency===String(req.body?.currency||payment.currency);
      const reconciliation=(await client.query(`INSERT INTO payment_reconciliations(payment_id,provider_reference,amount,currency,status,notes,reconciled_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[payment.id,providerReference,amount,payment.currency,matched?'matched':'mismatch',matched?'Provider-confirmed amount matched payment intent.':'Provider amount/currency did not match payment intent.',req.auth!.userId])).rows[0];
      if(!matched){await client.query('COMMIT');return res.status(409).json({error:'payment_mismatch',reconciliation});}
      const cash=(await client.query("SELECT id FROM ledger_accounts WHERE system_key='system:cash-clearing'")).rows[0];
      const entry=(await client.query(`INSERT INTO journal_entries(tenant_id,reference,entry_type,description,source_type,source_id,created_by)
        VALUES($1,$2,'funding',$3,'payment',$4,$5) RETURNING id`,[tenantId,`JE-${crypto.randomUUID().slice(0,18).toUpperCase()}`,`Wallet funding ${payment.reference}`,payment.id,req.auth!.userId])).rows[0];
      await client.query(`INSERT INTO journal_lines(journal_entry_id,ledger_account_id,debit,credit,description) VALUES
        ($1,$2,$3,0,'Gateway clearing receipt'),($1,$4,0,$3,'Customer wallet credit')`,[entry.id,cash.id,amount,payment.ledger_account_id]);
      await client.query(`UPDATE payments SET status='succeeded',provider_reference=$2,completed_at=now() WHERE id=$1`,[payment.id,providerReference]);
      await writeAudit(client,req.auth!.userId,tenantId,'billing.payment.reconciled','payment',payment.id,req);
      await client.query('COMMIT');
      res.json({payment:{...payment,status:'succeeded',provider_reference:providerReference},reconciliation,journalEntryId:entry.id});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }));

  app.post('/api/v1/payments/:id/refunds',authenticate,requirePermission('billing:manage'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const amount=Number(req.body?.amount); const reason=req.body?.reason?String(req.body.reason):null; const idempotency=String(req.get('Idempotency-Key')||req.body?.idempotencyKey||'');
    if(!Number.isFinite(amount)||amount<=0||!idempotency||idempotency.length<8) return res.status(400).json({error:'validation_error',message:'Positive refund amount and unique Idempotency-Key are required.'});
    const existing=await db.query('SELECT * FROM refunds WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,idempotency]);
    if(existing.rowCount)return res.json({refund:existing.rows[0],replayed:true});
    const payment=(await db.query(`SELECT id,amount,currency,status FROM payments WHERE id=$1 AND tenant_id=$2`,[req.params.id,tenantId])).rows[0];
    if(!payment)return res.status(404).json({error:'payment_not_found'});
    if(payment.status!=='succeeded')return res.status(409).json({error:'payment_not_refundable',message:'Only reconciled successful payments can be refunded.'});
    const refunded=(await db.query(`SELECT COALESCE(SUM(amount),0) AS amount FROM refunds WHERE payment_id=$1 AND status IN ('pending','succeeded')`,[payment.id])).rows[0];
    if(Number(refunded.amount)+amount>Number(payment.amount))return res.status(409).json({error:'refund_exceeds_payment'});
    const reference=`REF-${crypto.randomUUID().slice(0,18).toUpperCase()}`;
    const refund=(await db.query(`INSERT INTO refunds(payment_id,tenant_id,amount,reference,status,reason,idempotency_key,created_by)
      VALUES($1,$2,$3,$4,'pending',$5,$6,$7) RETURNING *`,[payment.id,tenantId,amount,reference,reason,idempotency,req.auth!.userId])).rows[0];
    await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,ip_address,user_agent) VALUES($1,$2,'billing.refund.create','refund',$3,$4,$5)`,[tenantId,req.auth!.userId,refund.id,req.ip,req.get('user-agent')||null]);
    res.status(201).json({refund,message:'Refund request created. Wallet funds are not reversed until the approved payment provider confirms the refund.'});
  }));

  app.get('/api/v1/payments',authenticate,requirePermission('billing:read'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const rows=await db.query('SELECT id,reference,provider,provider_reference,amount,currency,status,created_at,completed_at FROM payments WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100',[tenantId]);
    res.json({payments:rows.rows});
  }));

  app.get('/api/v1/pricing',authenticate,requirePermission('pricing:read'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const rows=await db.query(`SELECT p.code,p.name,p.currency,r.service,r.unit,r.unit_price,r.effective_from,r.effective_to
      FROM tenant_pricing_plans tp JOIN pricing_plans p ON p.id=tp.pricing_plan_id
      LEFT JOIN pricing_rates r ON r.pricing_plan_id=p.id AND r.effective_from<=now() AND (r.effective_to IS NULL OR r.effective_to>now())
      WHERE tp.tenant_id=$1 AND p.active=true ORDER BY r.service,r.effective_from DESC`,[tenantId]);
    res.json({pricing:rows.rows});
  }));

  app.post('/api/v1/usage',authenticate,requirePermission('usage:manage'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const service=String(req.body?.service||''); const unit=String(req.body?.unit||''); const units=Number(req.body?.units); const externalReference=req.body?.externalReference?String(req.body.externalReference):null;
    if(!['sms','voice','otp','api'].includes(service)||!unit||!Number.isFinite(units)||units<=0) return res.status(400).json({error:'validation_error',message:'Valid service, unit and positive units are required.'});
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      const rate=(await client.query(`SELECT r.unit_price FROM tenant_pricing_plans tp JOIN pricing_rates r ON r.pricing_plan_id=tp.pricing_plan_id
        WHERE tp.tenant_id=$1 AND r.service=$2 AND r.unit=$3 AND r.effective_from<=now() AND (r.effective_to IS NULL OR r.effective_to>now())
        ORDER BY r.effective_from DESC LIMIT 1 FOR SHARE`,[tenantId,service,unit])).rows[0];
      if(!rate){await client.query('ROLLBACK');return res.status(409).json({error:'pricing_not_configured',message:'No active tariff is configured for this service and unit. Configure an approved provider tariff before billing usage.'});}
      const amount=Math.round(units*Number(rate.unit_price)*100)/100;
      if(amount<=0){await client.query('ROLLBACK');return res.status(409).json({error:'pricing_not_configured',message:'The configured tariff is zero and cannot be used as a commercial billing price.'});}
      const wallet=(await client.query(`SELECT w.*,COALESCE((SELECT SUM(jl.credit-jl.debit) FROM journal_lines jl WHERE jl.ledger_account_id=w.ledger_account_id),0)::numeric(18,2) AS balance
        FROM wallets w WHERE w.tenant_id=$1 AND w.status='active' FOR UPDATE`,[tenantId])).rows[0];
      if(!wallet){await client.query('ROLLBACK');return res.status(404).json({error:'wallet_not_found'});}
      if(Number(wallet.balance)<amount){await client.query('ROLLBACK');return res.status(402).json({error:'insufficient_wallet_balance',message:'Wallet balance is insufficient for this usage charge.',balance:Number(wallet.balance),required:amount});}
      const usage=(await client.query(`INSERT INTO usage_records(tenant_id,service,units,unit,unit_price,amount,status,external_reference,billed_at)
        VALUES($1,$2,$3,$4,$5,$6,'billed',$7,now()) RETURNING *`,[tenantId,service,units,unit,rate.unit_price,amount,externalReference])).rows[0];
      const revenue=(await client.query("SELECT id FROM ledger_accounts WHERE system_key='system:service-revenue'")).rows[0];
      const entry=(await client.query(`INSERT INTO journal_entries(tenant_id,reference,entry_type,description,source_type,source_id,created_by)
        VALUES($1,$2,'usage',$3,'usage',$4,$5) RETURNING id`,[tenantId,`JE-${crypto.randomUUID().slice(0,18).toUpperCase()}`,`${service.toUpperCase()} usage charge`,usage.id,req.auth!.userId])).rows[0];
      await client.query(`INSERT INTO journal_lines(journal_entry_id,ledger_account_id,debit,credit,description) VALUES
        ($1,$2,$3,0,'Wallet usage deduction'),($1,$4,0,$3,'Communication service revenue')`,[entry.id,wallet.ledger_account_id,amount,revenue.id]);
      await writeAudit(client,req.auth!.userId,tenantId,'billing.usage.billed','usage',usage.id,req);
      await client.query('COMMIT');
      res.status(201).json({usage,journalEntryId:entry.id,balanceAfter:Number(wallet.balance)-amount});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }));

  app.get('/api/v1/usage',authenticate,requirePermission('usage:read'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const rows=await db.query('SELECT id,service,units,unit,unit_price,amount,status,external_reference,created_at,billed_at FROM usage_records WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100',[tenantId]);
    res.json({usage:rows.rows});
  }));

  app.get('/api/v1/billing/summary',authenticate,requirePermission('billing:read'),asyncRoute(async(req,res)=>{
    const tenantId=requireTenant(req,res); if(!tenantId)return;
    const wallet=await walletBalance(db,tenantId);
    const payments=(await db.query(`SELECT COALESCE(SUM(amount) FILTER(WHERE status='succeeded'),0)::numeric(18,2) AS funded,
      COALESCE(SUM(amount) FILTER(WHERE status='pending'),0)::numeric(18,2) AS pending FROM payments WHERE tenant_id=$1`,[tenantId])).rows[0];
    const usage=(await db.query(`SELECT COALESCE(SUM(amount),0)::numeric(18,2) AS usage_spend,COUNT(*)::int AS usage_count FROM usage_records WHERE tenant_id=$1 AND status='billed'`,[tenantId])).rows[0];
    res.json({wallet,payments,usage});
  }));

  app.get('/api/v1/reports/access-check',authenticate,requirePermission('reports:read'),(_req,res)=>res.json({access:true,scope:'active-organisation'}));

  // M8 Omnichannel customer identity and unified conversation threads.
  const ensureOmniTenant=(req:Request,res:express.Response)=>{if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected'});return null;}return req.auth.tenantId;};
  app.get('/api/v1/omnichannel/customers',authenticate,requirePermission('omni:read'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const q=String(req.query.q||'').trim();const rows=await db.query(`SELECT c.*,COUNT(DISTINCT v.id)::int AS conversation_count,MAX(v.last_message_at) AS last_contact_at FROM omni_customers c LEFT JOIN omni_conversations v ON v.customer_id=c.id AND v.tenant_id=c.tenant_id WHERE c.tenant_id=$1 AND ($2='' OR c.display_name ILIKE '%'||$2||'%' OR COALESCE(c.email,'') ILIKE '%'||$2||'%' OR COALESCE(c.phone,'') ILIKE '%'||$2||'%') GROUP BY c.id ORDER BY last_contact_at DESC NULLS LAST,c.display_name LIMIT 200`,[tenantId,q]);res.json({customers:rows.rows});}));
  app.post('/api/v1/omnichannel/customers',authenticate,requirePermission('omni:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const {displayName,email=null,phone=null,externalReference=null,channel,address}=req.body||{};if(typeof displayName!=='string'||displayName.trim().length<2||displayName.length>160||!['sms','voice','whatsapp','email','webchat'].includes(channel)||typeof address!=='string'||!address.trim()||address.length>254)return res.status(400).json({error:'validation_error',message:'Name, supported channel and customer channel address are required.'});const client=await db.connect();try{await client.query('BEGIN');const customer=(await client.query(`INSERT INTO omni_customers(tenant_id,display_name,email,phone,external_reference) VALUES($1,$2,$3,$4,$5) RETURNING *`,[tenantId,displayName.trim(),email,phone,externalReference])).rows[0];await client.query(`INSERT INTO omni_customer_identities(tenant_id,customer_id,channel,address) VALUES($1,$2,$3,$4)`,[tenantId,customer.id,channel,address.trim()]);await writeAudit(client,req.auth!.userId,tenantId,'omni.customer.create','omni_customer',customer.id,req);await client.query('COMMIT');res.status(201).json({customer});}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}));
  app.get('/api/v1/omnichannel/conversations',authenticate,requirePermission('omni:read'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const status=String(req.query.status||'');const channel=String(req.query.channel||'');const rows=await db.query(`SELECT v.*,c.display_name AS customer_name,c.email,c.phone,(SELECT body FROM omni_messages m WHERE m.conversation_id=v.id ORDER BY m.created_at DESC LIMIT 1) AS last_message FROM omni_conversations v JOIN omni_customers c ON c.id=v.customer_id AND c.tenant_id=v.tenant_id WHERE v.tenant_id=$1 AND ($2='' OR v.status=$2) AND ($3='' OR v.channel=$3) ORDER BY v.last_message_at DESC NULLS LAST,v.created_at DESC LIMIT 250`,[tenantId,status,channel]);res.json({conversations:rows.rows});}));
  app.post('/api/v1/omnichannel/conversations',authenticate,requirePermission('omni:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const {customerId,channel,direction='inbound',subject=null,body=''}=req.body||{};if(!['sms','voice','whatsapp','email','webchat'].includes(channel)||!['inbound','outbound'].includes(direction)||typeof body!=='string'||body.length>10000)return res.status(400).json({error:'validation_error'});const customer=await db.query('SELECT id FROM omni_customers WHERE id=$1 AND tenant_id=$2',[customerId,tenantId]);if(!customer.rowCount)return res.status(404).json({error:'customer_not_found'});const client=await db.connect();try{await client.query('BEGIN');const conv=(await client.query(`INSERT INTO omni_conversations(tenant_id,customer_id,channel,direction,subject,last_message_at) VALUES($1,$2,$3,$4,$5,CASE WHEN $6<>'' THEN now() ELSE NULL END) RETURNING *`,[tenantId,customerId,channel,direction,subject,body])).rows[0];if(body.trim())await client.query(`INSERT INTO omni_messages(tenant_id,conversation_id,channel,direction,body,sender_user_id) VALUES($1,$2,$3,$4,$5,$6)`,[tenantId,conv.id,channel,direction,body.trim(),req.auth!.userId]);await client.query(`INSERT INTO omni_conversation_events(tenant_id,conversation_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'created',$4::jsonb)`,[tenantId,conv.id,req.auth!.userId,JSON.stringify({channel,direction})]);await writeAudit(client,req.auth!.userId,tenantId,'omni.conversation.create','omni_conversation',conv.id,req);await client.query('COMMIT');res.status(201).json({conversation:conv});}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}));
  app.get('/api/v1/omnichannel/conversations/:id/messages',authenticate,requirePermission('omni:read'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const exists=await db.query('SELECT id FROM omni_conversations WHERE id=$1 AND tenant_id=$2',[req.params.id,tenantId]);if(!exists.rowCount)return res.status(404).json({error:'conversation_not_found'});const rows=await db.query('SELECT id,channel,direction,body,status,provider_message_id,sender_user_id,created_at,delivered_at FROM omni_messages WHERE conversation_id=$1 AND tenant_id=$2 ORDER BY created_at',[req.params.id,tenantId]);res.json({messages:rows.rows});}));
  app.post('/api/v1/omnichannel/conversations/:id/messages',authenticate,requirePermission('omni:reply'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const body=req.body?.body;if(typeof body!=='string'||!body.trim()||body.length>10000)return res.status(400).json({error:'validation_error',message:'Message must contain 1 to 10000 characters.'});const client=await db.connect();try{await client.query('BEGIN');const conv=(await client.query("SELECT id,channel,status FROM omni_conversations WHERE id=$1 AND tenant_id=$2 FOR UPDATE",[req.params.id,tenantId])).rows[0];if(!conv){await client.query('ROLLBACK');return res.status(404).json({error:'conversation_not_found'});}if(['resolved','closed'].includes(conv.status)){await client.query('ROLLBACK');return res.status(409).json({error:'conversation_not_open',message:'Reopen the conversation before replying.'});}const message=(await client.query(`INSERT INTO omni_messages(tenant_id,conversation_id,channel,direction,body,status,sender_user_id) VALUES($1,$2,$3,'outbound',$4,'recorded',$5) RETURNING *`,[tenantId,conv.id,conv.channel,body.trim(),req.auth!.userId])).rows[0];await client.query("UPDATE omni_conversations SET last_message_at=now(),updated_at=now() WHERE id=$1 AND tenant_id=$2",[conv.id,tenantId]);await client.query(`INSERT INTO omni_conversation_events(tenant_id,conversation_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'reply_recorded',$4::jsonb)`,[tenantId,conv.id,req.auth!.userId,JSON.stringify({messageId:message.id})]);await writeAudit(client,req.auth!.userId,tenantId,'omni.message.create','omni_message',message.id,req);await client.query('COMMIT');res.status(201).json({message,delivery:'not_submitted',notice:'Message recorded in the unified thread; no external channel delivery was attempted.'});}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}));
  app.patch('/api/v1/omnichannel/conversations/:id',authenticate,requirePermission('omni:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const {status,priority,assignedUserId}=req.body||{};if(status!==undefined&&!['open','pending','resolved','closed'].includes(status))return res.status(400).json({error:'validation_error'});if(priority!==undefined&&(!Number.isInteger(priority)||priority<1||priority>5))return res.status(400).json({error:'validation_error'});if(assignedUserId){const member=await db.query("SELECT 1 FROM tenant_memberships WHERE tenant_id=$1 AND user_id=$2 AND status='active'",[tenantId,assignedUserId]);if(!member.rowCount)return res.status(400).json({error:'assignee_not_in_organisation'});}const row=(await db.query(`UPDATE omni_conversations SET status=COALESCE($1,status),priority=COALESCE($2,priority),assigned_user_id=CASE WHEN $4 THEN $3::uuid ELSE assigned_user_id END,updated_at=now() WHERE id=$5 AND tenant_id=$6 RETURNING *`,[status??null,priority??null,assignedUserId??null,assignedUserId!==undefined,req.params.id,tenantId])).rows[0];if(!row)return res.status(404).json({error:'conversation_not_found'});await writeAudit(db,req.auth!.userId,tenantId,'omni.conversation.update','omni_conversation',row.id,req);res.json({conversation:row});}));
  app.get('/api/v1/omnichannel/summary',authenticate,requirePermission('omni:read'),asyncRoute(async(req,res)=>{const tenantId=ensureOmniTenant(req,res);if(!tenantId)return;const result=await db.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status='open')::int AS open,COUNT(*) FILTER(WHERE status='pending')::int AS pending,COUNT(*) FILTER(WHERE status='resolved')::int AS resolved,COUNT(*) FILTER(WHERE status='closed')::int AS closed FROM omni_conversations WHERE tenant_id=$1`,[tenantId]);const customers=await db.query('SELECT COUNT(*)::int AS total FROM omni_customers WHERE tenant_id=$1',[tenantId]);res.json({conversations:result.rows[0],customers:customers.rows[0].total});}));

  // M9 IVR: versioned call-flow definitions and deterministic simulation. No carrier media is connected.
  const ensureIvrTenant=(req:Request,res:express.Response)=>{if(!req.auth?.tenantId){res.status(400).json({error:'organisation_not_selected'});return null;}return req.auth.tenantId;};
  const ivrTypes=new Set(['start','prompt','menu','queue','transfer','voicemail','hangup']);
  const validateIvrDefinition=(definition:any)=>{
    if(!definition||typeof definition!=='object'||!Array.isArray(definition.nodes)||definition.nodes.length<2||definition.nodes.length>80||typeof definition.startNodeId!=='string')return 'A flow needs a startNodeId and between 2 and 80 nodes.';
    const ids=new Set<string>();
    for(const n of definition.nodes){if(!n||typeof n.id!=='string'||!n.id.trim()||n.id.length>80||ids.has(n.id))return 'Every node needs a unique id of at most 80 characters.';ids.add(n.id);if(!ivrTypes.has(n.type))return `Unsupported node type: ${String(n.type)}.`;if(n.prompt!==undefined&&(typeof n.prompt!=='string'||n.prompt.length>1200))return 'Prompt text must be at most 1200 characters.';if(n.type==='menu'&&(!n.options||typeof n.options!=='object'||Array.isArray(n.options)||!Object.keys(n.options).length))return 'Menu nodes need at least one digit option.';if(n.type==='menu'&&Object.keys(n.options).some(k=>! /^[0-9*#]$/.test(k)||typeof n.options[k]!=='string'))return 'Menu options must map a single DTMF digit to a node id.';}
    if(!ids.has(definition.startNodeId))return 'startNodeId must reference a node in this flow.';
    for(const n of definition.nodes){const refs=[n.nextNodeId,n.timeoutNextNodeId,...(n.type==='menu'?Object.values(n.options):[])].filter(Boolean);if(refs.some((id:any)=>typeof id!=='string'||!ids.has(id)))return `Node ${n.id} contains a reference to a missing node.`;}
    if(definition.nodes.find((n:any)=>n.id===definition.startNodeId)?.type!=='start')return 'The start node must have type start.';
    return null;
  };
  app.get('/api/v1/ivr/flows',authenticate,requirePermission('ivr:read'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const rows=await db.query(`SELECT f.*,v.published_at FROM ivr_flows f LEFT JOIN ivr_flow_versions v ON v.flow_id=f.id AND v.version=f.active_version WHERE f.tenant_id=$1 ORDER BY f.updated_at DESC`,[tenantId]);res.json({flows:rows.rows});}));
  app.post('/api/v1/ivr/flows',authenticate,requirePermission('ivr:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const {name,description=null,definition}=req.body||{};if(typeof name!=='string'||name.trim().length<2||name.length>160)return res.status(400).json({error:'validation_error',message:'Flow name must contain 2 to 160 characters.'});const issue=validateIvrDefinition(definition);if(issue)return res.status(400).json({error:'invalid_flow',message:issue});const client=await db.connect();try{await client.query('BEGIN');const flow=(await client.query(`INSERT INTO ivr_flows(tenant_id,name,description,draft_definition,created_by,updated_by) VALUES($1,$2,$3,$4::jsonb,$5,$5) RETURNING *`,[tenantId,name.trim(),description,JSON.stringify(definition),req.auth!.userId])).rows[0];await client.query('COMMIT');await writeAudit(db,req.auth!.userId,tenantId,'ivr.flow.create','ivr_flow',flow.id,req);res.status(201).json({flow,notice:'Draft saved. Publish a version before using it in a call flow.'});}catch(e:any){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'flow_name_exists'});throw e;}finally{client.release();}}));
  app.get('/api/v1/ivr/flows/:id',authenticate,requirePermission('ivr:read'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const flow=(await db.query('SELECT * FROM ivr_flows WHERE id=$1 AND tenant_id=$2',[req.params.id,tenantId])).rows[0];if(!flow)return res.status(404).json({error:'flow_not_found'});const versions=await db.query('SELECT id,version,published_by,published_at FROM ivr_flow_versions WHERE flow_id=$1 AND tenant_id=$2 ORDER BY version DESC',[flow.id,tenantId]);res.json({flow,versions:versions.rows});}));
  app.patch('/api/v1/ivr/flows/:id',authenticate,requirePermission('ivr:manage'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const {name,description,definition}=req.body||{};if(name!==undefined&&(typeof name!=='string'||name.trim().length<2||name.length>160))return res.status(400).json({error:'validation_error'});if(definition!==undefined){const issue=validateIvrDefinition(definition);if(issue)return res.status(400).json({error:'invalid_flow',message:issue});}const row=(await db.query(`UPDATE ivr_flows SET name=COALESCE($1,name),description=CASE WHEN $2 THEN $3 ELSE description END,draft_definition=CASE WHEN $4 THEN $5::jsonb ELSE draft_definition END,updated_by=$6,updated_at=now() WHERE id=$7 AND tenant_id=$8 RETURNING *`,[name?.trim()??null,description!==undefined,description??null,definition!==undefined,definition===undefined?null:JSON.stringify(definition),req.auth!.userId,req.params.id,tenantId])).rows[0];if(!row)return res.status(404).json({error:'flow_not_found'});await writeAudit(db,req.auth!.userId,tenantId,'ivr.flow.update','ivr_flow',row.id,req);res.json({flow:row,notice:definition!==undefined?'Flow metadata updated. The submitted definition is validated; publish payload separately to create an immutable version.':'Flow updated.'});}));
  app.post('/api/v1/ivr/flows/:id/publish',authenticate,requirePermission('ivr:publish'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const issueInput=req.body?.definition;const definitionProvided=issueInput!==undefined;const definition=issueInput;const client=await db.connect();try{await client.query('BEGIN');const flow=(await client.query('SELECT * FROM ivr_flows WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[req.params.id,tenantId])).rows[0];if(!flow){await client.query('ROLLBACK');return res.status(404).json({error:'flow_not_found'});}const finalDefinition=definitionProvided?definition:flow.draft_definition;const issue=validateIvrDefinition(finalDefinition);if(issue){await client.query('ROLLBACK');return res.status(400).json({error:'invalid_flow',message:issue});}const version=flow.active_version+1;const published=(await client.query(`INSERT INTO ivr_flow_versions(tenant_id,flow_id,version,definition,published_by) VALUES($1,$2,$3,$4::jsonb,$5) RETURNING *`,[tenantId,flow.id,version,JSON.stringify(finalDefinition),req.auth!.userId])).rows[0];await client.query(`UPDATE ivr_flows SET status='published',active_version=$1,draft_definition=$3::jsonb,updated_by=$2,updated_at=now() WHERE id=$4 AND tenant_id=$5`,[version,req.auth!.userId,JSON.stringify(finalDefinition),flow.id,tenantId]);await writeAudit(client,req.auth!.userId,tenantId,'ivr.flow.publish','ivr_flow_version',published.id,req);await client.query('COMMIT');res.status(201).json({version:published,notice:'Immutable flow version published. Live carrier execution is not enabled.'});}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}));
  app.post('/api/v1/ivr/flows/:id/simulate',authenticate,requirePermission('ivr:simulate'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const flow=(await db.query(`SELECT f.id,v.id AS version_id,v.version,v.definition FROM ivr_flows f JOIN ivr_flow_versions v ON v.flow_id=f.id AND v.version=f.active_version WHERE f.id=$1 AND f.tenant_id=$2 AND f.status='published'`,[req.params.id,tenantId])).rows[0];if(!flow)return res.status(409).json({error:'flow_not_published',message:'Publish a valid flow version before simulation.'});const digits=String(req.body?.digits||'').replace(/[^0-9*#]/g,'').slice(0,32);const nodes=flow.definition.nodes as any[];const byId=new Map(nodes.map(n=>[n.id,n]));let current=flow.definition.startNodeId;let cursor=0;const steps:any[]=[];let terminal='completed';for(let i=0;i<40;i++){const node:any=byId.get(current);if(!node){terminal='failed';break;}let outcome='visited';let next=node.nextNodeId||null;const details:any={prompt:node.prompt||null};if(node.type==='menu'){const digit=digits[cursor++]||null;details.digit=digit;next=digit?node.options?.[digit]||node.timeoutNextNodeId||null:node.timeoutNextNodeId||null;outcome=next?'digit_routed':'no_input_or_invalid';}else if(node.type==='queue'){details.queueId=node.queueId||null;outcome='queue_handoff_simulated';}else if(node.type==='transfer'){details.destination=node.destination||null;outcome='transfer_simulated';}else if(node.type==='voicemail'){outcome='voicemail_prompt_simulated';}else if(node.type==='hangup'){outcome='hangup';next=null;}steps.push({nodeId:node.id,nodeType:node.type,outcome,details});if(node.type==='hangup'||!next){if(node.type!=='hangup'&&node.type!=='queue'&&node.type!=='transfer'&&node.type!=='voicemail')terminal='completed';break;}current=next;if(i===39)terminal='failed';}
    const client=await db.connect();try{await client.query('BEGIN');const execution=(await client.query(`INSERT INTO ivr_executions(tenant_id,flow_id,flow_version_id,caller_number,status,input_digits,result,finished_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,now()) RETURNING *`,[tenantId,flow.id,flow.version_id,typeof req.body?.callerNumber==='string'?req.body.callerNumber.slice(0,40):null,'simulated',digits,JSON.stringify({terminal,stepCount:steps.length,simulationOnly:true})])).rows[0];for(const step of steps)await client.query(`INSERT INTO ivr_execution_steps(tenant_id,execution_id,node_id,node_type,outcome,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,[tenantId,execution.id,step.nodeId,step.nodeType,step.outcome,JSON.stringify(step.details)]);await writeAudit(client,req.auth!.userId,tenantId,'ivr.flow.simulate','ivr_execution',execution.id,req);await client.query('COMMIT');res.status(201).json({execution,steps,notice:'Simulation only. No live call, media playback, queue transfer or carrier connection occurred.'});}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}));
  app.get('/api/v1/ivr/executions',authenticate,requirePermission('ivr:read'),asyncRoute(async(req,res)=>{const tenantId=ensureIvrTenant(req,res);if(!tenantId)return;const rows=await db.query(`SELECT e.*,f.name AS flow_name,v.version FROM ivr_executions e JOIN ivr_flows f ON f.id=e.flow_id JOIN ivr_flow_versions v ON v.id=e.flow_version_id WHERE e.tenant_id=$1 ORDER BY e.started_at DESC LIMIT 100`,[tenantId]);res.json({executions:rows.rows});}));

  // M10 Reseller and white-label: reseller tenants manage only their own downstream customer tenants.
  const resellerTenant=(req:Request,res:express.Response)=>{const id=req.auth?.tenantId;if(!id){res.status(400).json({error:'organisation_required',message:'Switch to an organisation before using reseller services.'});return null;}return id;};
  app.get('/api/v1/reseller/profile',authenticate,requirePermission('reseller:read'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const result=await db.query('SELECT * FROM reseller_accounts WHERE tenant_id=$1',[tenantId]);res.json({profile:result.rows[0]||null});}));
  app.post('/api/v1/reseller/apply',authenticate,requirePermission('reseller:apply'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const {legalName,contactEmail}=req.body||{};if(typeof legalName!=='string'||legalName.trim().length<2||legalName.length>180||typeof contactEmail!=='string'||!emailPattern.test(contactEmail)||contactEmail.length>254)return res.status(400).json({error:'validation_error',message:'Provide a legal name and valid contact email.'});const existing=await db.query('SELECT status FROM reseller_accounts WHERE tenant_id=$1',[tenantId]);if(existing.rowCount)return res.status(409).json({error:'application_exists',message:'A reseller application already exists for this organisation.'});const row=(await db.query(`INSERT INTO reseller_accounts(tenant_id,legal_name,contact_email) VALUES($1,$2,lower($3)) RETURNING *`,[tenantId,legalName.trim(),contactEmail.trim()])).rows[0];await writeAudit(db,req.auth!.userId,tenantId,'reseller.apply','reseller_account',row.id,req);res.status(201).json({profile:row,message:'Application submitted for platform review.'});}));
  app.post('/api/v1/admin/resellers/:tenantId/review',authenticate,asyncRoute(async(req,res)=>{if(!req.auth?.isPlatformOwner)return res.status(403).json({error:'forbidden',message:'Platform Owner access required.'});const status=req.body?.status;if(!['active','rejected','suspended'].includes(status))return res.status(400).json({error:'validation_error',message:'Status must be active, rejected or suspended.'});const row=(await db.query(`UPDATE reseller_accounts SET status=$1,approved_by=$2,approved_at=CASE WHEN $1='active' THEN now() ELSE approved_at END,updated_at=now() WHERE tenant_id=$3 RETURNING *`,[status,req.auth.userId,req.params.tenantId])).rows[0];if(!row)return res.status(404).json({error:'reseller_not_found'});await writeAudit(db,req.auth.userId,req.params.tenantId,'reseller.review','reseller_account',row.id,req);res.json({profile:row});}));
  app.get('/api/v1/reseller/customers',authenticate,requirePermission('reseller:customers'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const active=await db.query("SELECT status FROM reseller_accounts WHERE tenant_id=$1",[tenantId]);if(active.rows[0]?.status!=='active')return res.status(403).json({error:'reseller_not_active',message:'An approved, active reseller account is required.'});const rows=await db.query(`SELECT rc.id,rc.created_at,t.id AS tenant_id,t.legal_name,t.display_name,t.slug,t.status FROM reseller_customers rc JOIN tenants t ON t.id=rc.customer_tenant_id WHERE rc.reseller_tenant_id=$1 ORDER BY rc.created_at DESC`,[tenantId]);res.json({customers:rows.rows});}));
  app.post('/api/v1/reseller/customers',authenticate,requirePermission('reseller:customers'),asyncRoute(async(req,res)=>{const resellerId=resellerTenant(req,res);if(!resellerId)return;const active=await db.query("SELECT status FROM reseller_accounts WHERE tenant_id=$1",[resellerId]);if(active.rows[0]?.status!=='active')return res.status(403).json({error:'reseller_not_active',message:'An approved, active reseller account is required.'});const {organisationName,ownerUserId}=req.body||{};if(typeof organisationName!=='string'||organisationName.trim().length<2||organisationName.length>160||typeof ownerUserId!=='string')return res.status(400).json({error:'validation_error',message:'Organisation name and an existing ownerUserId are required.'});const client=await db.connect();try{await client.query('BEGIN');const user=(await client.query("SELECT id FROM users WHERE id=$1 AND status='active'",[ownerUserId])).rows[0];if(!user){await client.query('ROLLBACK');return res.status(404).json({error:'owner_not_found',message:'The customer owner must have an existing active platform account.'});}const slug=`${slugify(organisationName)||'customer'}-${crypto.randomUUID().slice(0,8)}`;const tenant=(await client.query(`INSERT INTO tenants(legal_name,display_name,slug,status) VALUES($1,$1,$2,'active') RETURNING id,legal_name,display_name,slug,status`,[organisationName.trim(),slug])).rows[0];const role=(await client.query("SELECT id FROM roles WHERE code='tenant_admin'")).rows[0];await client.query("INSERT INTO tenant_memberships(tenant_id,user_id,role_id,status) VALUES($1,$2,$3,'active')",[tenant.id,user.id,role.id]);await client.query('INSERT INTO reseller_customers(reseller_tenant_id,customer_tenant_id,created_by) VALUES($1,$2,$3)',[resellerId,tenant.id,req.auth!.userId]);await writeAudit(client,req.auth!.userId,resellerId,'reseller.customer.create','tenant',tenant.id,req);await client.query('COMMIT');res.status(201).json({customer:tenant,message:'Customer organisation created and linked. Its data remains tenant-isolated.'});}catch(e:any){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'customer_conflict'});throw e;}finally{client.release();}}));
  app.get('/api/v1/reseller/pricing',authenticate,requirePermission('reseller:pricing'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const rows=await db.query('SELECT * FROM reseller_price_rules WHERE reseller_tenant_id=$1 ORDER BY service_code,customer_tenant_id NULLS FIRST,created_at DESC',[tenantId]);res.json({rules:rows.rows});}));
  app.post('/api/v1/reseller/pricing',authenticate,requirePermission('reseller:pricing'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const active=await db.query("SELECT status FROM reseller_accounts WHERE tenant_id=$1",[tenantId]);if(active.rows[0]?.status!=='active')return res.status(403).json({error:'reseller_not_active'});const {serviceCode,currency='GHS',upstreamCostMinor,customerPriceMinor,customerTenantId=null}=req.body||{};if(!['sms','voice','voice_broadcast','otp'].includes(serviceCode)||!Number.isSafeInteger(upstreamCostMinor)||!Number.isSafeInteger(customerPriceMinor)||upstreamCostMinor<0||customerPriceMinor<upstreamCostMinor||typeof currency!=='string'||!/^[A-Z]{3}$/.test(currency))return res.status(400).json({error:'validation_error',message:'Use a supported service, ISO currency and integer minor-unit prices; customer price cannot be below upstream cost.'});if(customerTenantId){const linked=await db.query('SELECT 1 FROM reseller_customers WHERE reseller_tenant_id=$1 AND customer_tenant_id=$2',[tenantId,customerTenantId]);if(!linked.rowCount)return res.status(404).json({error:'customer_not_linked'});}const row=(await db.query(`INSERT INTO reseller_price_rules(reseller_tenant_id,customer_tenant_id,service_code,currency,upstream_cost_minor,customer_price_minor,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[tenantId,customerTenantId,serviceCode,currency,upstreamCostMinor,customerPriceMinor,req.auth!.userId])).rows[0];await writeAudit(db,req.auth!.userId,tenantId,'reseller.pricing.create','reseller_price_rule',row.id,req);res.status(201).json({rule:row});}));
  app.patch('/api/v1/reseller/branding',authenticate,requirePermission('reseller:apply'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const {brandName,logoUrl,supportEmail,customDomain}=req.body||{};if(brandName!==undefined&&(typeof brandName!=='string'||brandName.length>120)||logoUrl!==undefined&&(typeof logoUrl!=='string'||logoUrl.length>1000||!/^https:\/\//i.test(logoUrl))||supportEmail!==undefined&&(typeof supportEmail!=='string'||!emailPattern.test(supportEmail))||customDomain!==undefined&&(typeof customDomain!=='string'||customDomain.length>253||!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(customDomain)))return res.status(400).json({error:'validation_error',message:'Branding fields are invalid. Logo URLs must use HTTPS; custom domains are saved but not verified or activated.'});const row=(await db.query(`UPDATE reseller_accounts SET brand_name=COALESCE($1,brand_name),logo_url=COALESCE($2,logo_url),support_email=COALESCE($3,support_email),custom_domain=COALESCE($4,custom_domain),updated_at=now() WHERE tenant_id=$5 RETURNING *`,[brandName??null,logoUrl??null,supportEmail??null,customDomain??null,tenantId])).rows[0];if(!row)return res.status(404).json({error:'reseller_application_required'});await db.query('INSERT INTO reseller_branding_events(reseller_tenant_id,actor_user_id,changed_fields) VALUES($1,$2,$3::jsonb)',[tenantId,req.auth!.userId,JSON.stringify({brandName,logoUrl,supportEmail,customDomain})]);await writeAudit(db,req.auth!.userId,tenantId,'reseller.branding.update','reseller_account',row.id,req);res.json({profile:row,message:'Brand settings saved. Domain ownership verification, DNS, certificates and white-label hostname activation are separate deployment tasks.'});}));
  app.get('/api/v1/reseller/summary',authenticate,requirePermission('reseller:read'),asyncRoute(async(req,res)=>{const tenantId=resellerTenant(req,res);if(!tenantId)return;const profile=(await db.query('SELECT status,brand_name,custom_domain FROM reseller_accounts WHERE tenant_id=$1',[tenantId])).rows[0]||null;const customers=await db.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE t.status=\'active\')::int AS active FROM reseller_customers rc JOIN tenants t ON t.id=rc.customer_tenant_id WHERE rc.reseller_tenant_id=$1',[tenantId]);const rules=await db.query('SELECT count(*)::int AS total FROM reseller_price_rules WHERE reseller_tenant_id=$1 AND active=true',[tenantId]);res.json({profile,customers:customers.rows[0],activePricingRules:rules.rows[0].total});}));

  app.use((err:any,req:express.Request,res:express.Response,_next:express.NextFunction)=>{
    const code=err?.code==='23505'?409:err?.type==='entity.too.large'?413:err?.message==='Origin is not allowed by CORS'?403:500;
    res.status(code).json({error:code===500?'internal_error':code===409?'conflict':code===413?'payload_too_large':'request_rejected',message:code===500?'An unexpected server error occurred.':code===409?'The requested record conflicts with an existing record.':code===413?'Request body exceeds the configured size limit.':'Request origin is not allowed.',requestId:(req as any).requestId});
  });
  // Optional single-origin hosting: serve the built portal from the API (used by the online preview).
  const webDist=process.env.WEB_DIST_DIR?resolvePath(process.env.WEB_DIST_DIR):'';
  if(webDist&&existsSync(resolvePath(webDist,'index.html'))){
    // index.html must always be revalidated so visitors get new releases immediately;
    // fingerprinted files under /assets never change and can be cached for a year.
    app.use(express.static(webDist,{index:'index.html',setHeaders:(res,filePath)=>{
      if(filePath.endsWith('index.html')) res.setHeader('Cache-Control','no-cache');
      else if(filePath.includes(`${'/'}assets${'/'}`)) res.setHeader('Cache-Control','public, max-age=31536000, immutable');
      else res.setHeader('Cache-Control','public, max-age=3600');
    }}));
    app.get(/^\/(?!api\/|health$|ready$|metrics$).*/,(_req,res)=>{res.setHeader('Cache-Control','no-cache');res.sendFile(resolvePath(webDist,'index.html'));});
  }
  app.use((_req,res)=>res.status(404).json({error:'not_found',message:'The requested endpoint does not exist.'}));
  return app;
}
function cryptoRandomSuffix(){return crypto.randomUUID().slice(0,8);}
