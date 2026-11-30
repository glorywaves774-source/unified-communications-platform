-- v13 fix: tenant provisioning under row-level security.
--
-- Defect found when the suite first ran against PostgreSQL as the restricted
-- runtime role (ucp_api): INSERT INTO tenants fired ensure_tenant_wallet(),
-- whose INSERTs into ledger_accounts / wallets / tenant_pricing_plans were
-- rejected by tenant_isolation_policy because no tenant context exists yet
-- for a brand-new tenant. Registration and organisation creation returned 500.
--
-- The trigger only ever writes rows for NEW.id (the tenant being created), so
-- it is safe to run it with the owner's rights. search_path is pinned to stop
-- object-shadowing attacks against a SECURITY DEFINER function.
-- NOTE: this relies on ucp_owner bypassing RLS (RLS is ENABLED, not FORCED).
-- If FORCE ROW LEVEL SECURITY is adopted later, set app.tenant_id inside this
-- function instead.
ALTER FUNCTION ensure_tenant_wallet() SECURITY DEFINER;
ALTER FUNCTION ensure_tenant_wallet() SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION ensure_tenant_wallet() FROM PUBLIC;
