-- Run as PostgreSQL administrator BEFORE the first migration.
-- Login passwords must be injected through a secret manager, not stored here.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_owner') THEN
    CREATE ROLE ucp_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_runtime') THEN
    CREATE ROLE ucp_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
  -- v13: read-only group for the backup login (grants applied by secure_roles.sql)
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ucp_backup_reader') THEN
    CREATE ROLE ucp_backup_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END $$;
GRANT USAGE, CREATE ON SCHEMA public TO ucp_owner;
-- Provision login identities separately, for example:
-- CREATE ROLE ucp_api LOGIN INHERIT PASSWORD '<secret-from-secret-manager>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
-- GRANT ucp_runtime TO ucp_api;
-- CREATE ROLE ucp_migrator LOGIN INHERIT PASSWORD '<different-secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
-- GRANT ucp_owner TO ucp_migrator;

-- Extensions require database CREATE privilege, which ucp_owner deliberately lacks.
-- Install them here as the administrator so migration 001's IF NOT EXISTS is a no-op.
-- (Fix found during v13 PostgreSQL execution: migration 001 previously failed with 42501.)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
