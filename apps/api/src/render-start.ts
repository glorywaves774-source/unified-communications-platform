/**
 * Start-up for a hosted preview (e.g. Render) where the provided database login
 * owns the database and has CREATEROLE but is NOT a superuser.
 *
 * On every boot (all steps are idempotent):
 *   1. as the provided admin login: bootstrap privilege groups + pgcrypto, create/refresh
 *      the ucp_api and ucp_migrator logins from secrets in the environment;
 *   2. as ucp_migrator: apply migrations (SET ROLE ucp_owner);
 *   3. as admin: apply role hardening (secure_roles.sql);
 *   4. as ucp_api: run database security checks C1–C6 — the server does NOT start if they fail;
 *   5. start the API (which also serves the built portal when WEB_DIST_DIR is set) as ucp_api.
 *
 * Required env: DATABASE_ADMIN_URL, UCP_API_DB_PASSWORD, UCP_MIGRATOR_DB_PASSWORD.
 * Not used by local development (see README) and never prints secrets.
 */
import './env.js';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { copyDatabaseIfFresh } from './copy-database.js';

const here = dirname(fileURLToPath(import.meta.url));
const apiRoot = resolve(here, '..');
const repoRoot = resolve(apiRoot, '../..');

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.length < 3) { console.error(`[preview-setup] ${name} is not set.`); process.exit(1); }
  return v;
}
const serverAdminUrl = required('DATABASE_ADMIN_URL');
// Optional: create and use a SEPARATE database inside an existing server (e.g. sharing another
// project's Render instance). Only that new database is ever modified.
const previewDb = process.env.PREVIEW_DATABASE_NAME || '';
if (previewDb && !/^[a-z][a-z0-9_]{2,40}$/.test(previewDb)) { console.error('[preview-setup] PREVIEW_DATABASE_NAME must be lowercase letters, digits or _.'); process.exit(1); }
// During a move between servers, Render may restart the service before DATABASE_ADMIN_URL points at
// the new server. Refuse to start in that half-switched state (the running deploy keeps serving),
// so nothing is ever created on the old server.
if (process.env.COPY_FROM_ADMIN_URL && new URL(process.env.COPY_FROM_ADMIN_URL).host === new URL(serverAdminUrl).host) {
  console.error('[preview-setup] waiting for the new database: DATABASE_ADMIN_URL still points at the old server. Not starting; the previous deploy keeps serving.');
  process.exit(1);
}
const adminUrl = previewDb ?(() => { const u = new URL(serverAdminUrl); u.pathname = `/${previewDb}`; return u.toString(); })() : serverAdminUrl;
// Render sets RENDER_EXTERNAL_URL (https://<service>.onrender.com); use it unless overridden.
if (process.env.RENDER_EXTERNAL_URL) {
  process.env.CORS_ORIGINS ||= process.env.RENDER_EXTERNAL_URL;
  process.env.APP_BASE_URL ||= process.env.RENDER_EXTERNAL_URL;
}
const apiPassword = required('UCP_API_DB_PASSWORD');
const migratorPassword = required('UCP_MIGRATOR_DB_PASSWORD');
if (apiPassword.length < 24 || migratorPassword.length < 24) { console.error('[preview-setup] database passwords must be at least 24 characters.'); process.exit(1); }

const withLogin = (base: string, user: string, password: string) => {
  const u = new URL(base); u.username = user; u.password = password; return u.toString();
};
const apiUrl = withLogin(adminUrl, 'ucp_api', apiPassword);
const migratorUrl = withLogin(adminUrl, 'ucp_migrator', migratorPassword);
const sslOption = /sslmode=require/.test(adminUrl) || process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;

async function runSql(url: string, label: string, sql: string) {
  const client = new pg.Client({ connectionString: url, ssl: sslOption });
  client.on('notice', n => console.log(`[preview-setup] ${n.message}`));
  await client.connect();
  try { await client.query(sql); console.log(`[preview-setup] ${label}: ok`); }
  finally { await client.end(); }
}
const sqlFile = async (rel: string) => (await readFile(resolve(repoRoot, rel), 'utf8'))
  .split('\n').filter(l => !l.trimStart().startsWith('\\')).join('\n');

function runNode(label: string, script: string, args: string[], env: Record<string, string>) {
  const r = spawnSync(process.execPath, [resolve(here, script), ...args], { cwd: apiRoot, env: { ...process.env, ...env }, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`[preview-setup] ${label} FAILED (exit ${r.status}).`); process.exit(1); }
  console.log(`[preview-setup] ${label}: ok`);
}

try {
  console.log('[preview-setup] starting database setup');
  if (previewDb) {
    const c = new pg.Client({ connectionString: serverAdminUrl, ssl: sslOption }); await c.connect();
    try {
      const exists = (await c.query('SELECT 1 FROM pg_database WHERE datname=$1', [previewDb])).rowCount;
      if (!exists) { await c.query(`CREATE DATABASE ${previewDb}`); console.log(`[preview-setup] created separate database ${previewDb}`); }
      else console.log(`[preview-setup] using existing separate database ${previewDb}`);
    } finally { await c.end(); }
  }
  await runSql(adminUrl, 'bootstrap roles', await sqlFile('database/operations/bootstrap_roles.sql'));
  // Logins are created by the admin login (CREATEROLE). PostgreSQL 16+ gives the creator ADMIN OPTION,
  // which lets it grant memberships. The admin also needs SET on ucp_owner for secure_roles.sql.
  await runSql(adminUrl, 'preview logins', `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_api') THEN
        EXECUTE format('CREATE ROLE ucp_api LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', ${pgLiteral(apiPassword)});
      ELSE EXECUTE format('ALTER ROLE ucp_api WITH LOGIN PASSWORD %L', ${pgLiteral(apiPassword)}); END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_migrator') THEN
        EXECUTE format('CREATE ROLE ucp_migrator LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', ${pgLiteral(migratorPassword)});
      ELSE EXECUTE format('ALTER ROLE ucp_migrator WITH LOGIN PASSWORD %L', ${pgLiteral(migratorPassword)}); END IF;
      EXECUTE format('GRANT CONNECT ON DATABASE %I TO ucp_api, ucp_migrator', current_database());
    END $$;
    GRANT ucp_runtime TO ucp_api;
    GRANT ucp_owner TO ucp_migrator;
    GRANT ucp_owner TO CURRENT_USER;`);
  runNode('migrations', 'migrate.js', [], { DATABASE_MIGRATION_URL: migratorUrl });
  // One-time move from an old database (e.g. the free shared server) into this one.
  // Copies only into a fresh database with no accounts; otherwise it does nothing.
  const copyFromServer = process.env.COPY_FROM_ADMIN_URL || '';
  const copyFromDb = process.env.COPY_FROM_DATABASE_NAME || '';
  if (copyFromServer) {
    if (copyFromDb && !/^[a-z][a-z0-9_]{2,40}$/.test(copyFromDb)) throw new Error('COPY_FROM_DATABASE_NAME must be lowercase letters, digits or _.');
    const sourceUrl = copyFromDb ? (() => { const u = new URL(copyFromServer); u.pathname = `/${copyFromDb}`; return u.toString(); })() : copyFromServer;
    if (sourceUrl === adminUrl) throw new Error('COPY_FROM points at this same database.');
    const sourceSsl = /sslmode=require/.test(sourceUrl) || process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
    const result = await copyDatabaseIfFresh(sourceUrl, adminUrl, { sourceSsl, targetSsl: sslOption });
    console.log(`[preview-setup] data copy: ${result.reason}`);
  }
  await runSql(adminUrl, 'role hardening',await sqlFile('database/operations/secure_roles.sql'));
  await runSql(apiUrl, 'database security checks C1-C6', await sqlFile('tests/db/verify_security.sql'));
} catch (error: any) {
  console.error(`[preview-setup] FAILED: ${error?.message || error}`);
  process.exit(1);
}

process.env.DATABASE_URL = apiUrl;
delete process.env.DATABASE_ADMIN_URL; delete process.env.UCP_MIGRATOR_DB_PASSWORD; delete process.env.COPY_FROM_ADMIN_URL;
console.log('[preview-setup] complete; starting API as restricted login ucp_api');
await import('./server.js');

/** SQL string literal for embedding inside the DO block (single quotes doubled). */
function pgLiteral(value: string): string { return `'${value.replace(/'/g, "''")}'`; }
