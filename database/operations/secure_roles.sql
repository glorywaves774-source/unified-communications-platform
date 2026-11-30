-- Execute once as a PostgreSQL administrator AFTER migrations 001-014.
-- This script creates non-login privilege groups and transfers object ownership.
-- Create the login identities separately using your secret manager; never commit passwords.
-- For a fresh deployment, create the roles before running migrations, then run
-- migrations through a login that can SET ROLE ucp_owner.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_owner') THEN
    CREATE ROLE ucp_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_runtime') THEN
    CREATE ROLE ucp_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END $$;

-- Existing objects are moved away from the administrator/deployment login.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO ucp_owner', r.tablename);
  END LOOP;
  FOR r IN SELECT sequencename FROM pg_sequences WHERE schemaname='public' LOOP
    EXECUTE format('ALTER SEQUENCE public.%I OWNER TO ucp_owner', r.sequencename);
  END LOOP;
  -- Extension-owned functions (e.g. pgcrypto's digest) are skipped: they belong to the extension, and on
  -- managed databases (Render, RDS...) they are owned by the platform and cannot be re-owned (found in v14 preview test).
  FOR r IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
           WHERE n.nspname='public'
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO ucp_owner', r.signature);
  END LOOP;
END $$;

ALTER SCHEMA public OWNER TO ucp_owner;
GRANT USAGE ON SCHEMA public TO ucp_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ucp_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ucp_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ucp_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.audit_events FROM ucp_runtime, PUBLIC;

-- Ensure future migration-created objects have the intended ownership/grants.
ALTER DEFAULT PRIVILEGES FOR ROLE ucp_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ucp_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE ucp_owner IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ucp_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE ucp_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO ucp_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE ucp_owner IN SCHEMA public
  REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM PUBLIC;

-- IMPORTANT: provision a login with your secret manager, then grant membership:
-- CREATE ROLE ucp_api LOGIN INHERIT PASSWORD '<injected-secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
-- GRANT ucp_runtime TO ucp_api;
-- CREATE ROLE ucp_migrator LOGIN INHERIT PASSWORD '<separate-injected-secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
-- GRANT ucp_owner TO ucp_migrator;
-- Configure API DATABASE_URL with ucp_api credentials.
-- Configure DATABASE_MIGRATION_URL with a separately controlled migration identity
-- that can SET ROLE ucp_owner. Never use the API login for migrations.

-- v13: dedicated read-only backup identity.
-- Found during the v13 backup drill: pg_dump as the runtime role correctly fails
-- ("query would be affected by row-level security policy"). Backups need a
-- separate read-only login with BYPASSRLS. BYPASSRLS is a role attribute and is
-- NOT inherited through membership, so it must be set on the login itself.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_backup_reader') THEN
    CREATE ROLE ucp_backup_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO ucp_backup_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ucp_backup_reader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ucp_backup_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE ucp_owner IN SCHEMA public GRANT SELECT ON TABLES TO ucp_backup_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE ucp_owner IN SCHEMA public GRANT SELECT ON SEQUENCES TO ucp_backup_reader;
-- Provision the login via your secret manager, for example:
-- CREATE ROLE ucp_backup LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '<injected-secret>';
-- GRANT ucp_backup_reader TO ucp_backup;
-- Use ucp_backup ONLY for scripts/backup-encrypted.sh. It can read every tenant's data:
-- restrict network access to it and store its credential separately from the API's.
