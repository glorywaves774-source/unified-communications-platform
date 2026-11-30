-- LOCAL DEVELOPMENT ONLY. Executed automatically by the postgres container on first
-- start (docker-entrypoint-initdb.d). These passwords are public and match
-- .env.example. NEVER use this file or these passwords in any shared environment.
CREATE ROLE ucp_api      LOGIN INHERIT PASSWORD 'ucp_api_dev_password'      NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE ucp_migrator LOGIN INHERIT PASSWORD 'ucp_migrator_dev_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE ucp_backup   LOGIN BYPASSRLS PASSWORD 'ucp_backup_dev_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT ucp_runtime TO ucp_api;
GRANT ucp_owner   TO ucp_migrator;
GRANT ucp_backup_reader TO ucp_backup;
