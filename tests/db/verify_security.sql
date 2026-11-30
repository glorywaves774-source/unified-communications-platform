-- UCP database security verification (v13).
-- Run as the RESTRICTED RUNTIME LOGIN (ucp_api), never as an owner/superuser:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/db/verify_security.sql
-- Every check RAISEs an exception on failure, so a clean exit means all passed.
\set QUIET on
\pset tuples_only on

-- C1: runtime role is least-privileged
DO $$ DECLARE r record; BEGIN
  SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb INTO r FROM pg_roles WHERE rolname = current_user;
  IF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb THEN
    RAISE EXCEPTION 'C1 FAIL: % has elevated attributes %', current_user, r; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND pg_has_role(current_user, c.relowner, 'USAGE')) THEN
    RAISE EXCEPTION 'C1 FAIL: % owns (or inherits ownership of) public relations and would bypass RLS', current_user; END IF;
  IF pg_has_role(current_user, 'ucp_owner', 'MEMBER') THEN RAISE EXCEPTION 'C1 FAIL: runtime login is a member of ucp_owner'; END IF;
  RAISE NOTICE 'C1 PASS: runtime role % is not superuser/bypassrls and owns no tables', current_user;
END $$;

-- C2: every tenant-keyed table has RLS enabled and a policy
DO $$ DECLARE missing text; BEGIN
  SELECT string_agg(DISTINCT c.table_name, ', ') INTO missing
  FROM information_schema.columns c JOIN pg_class k ON k.relname=c.table_name AND k.relnamespace='public'::regnamespace
  WHERE c.table_schema='public' AND c.column_name='tenant_id' AND k.relkind='r'
    AND c.table_name NOT IN ('tenants','tenant_memberships','audit_events')
    AND (NOT k.relrowsecurity OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=k.oid));
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'C2 FAIL: tenant tables without RLS/policy: %', missing; END IF;
  RAISE NOTICE 'C2 PASS: all tenant_id tables have RLS enabled with a policy';
END $$;

-- C3: with no tenant context, tenant data is invisible (fail-closed)
DO $$ DECLARE t record; n bigint; leaks text := ''; BEGIN
  PERFORM set_config('app.tenant_id','',true); PERFORM set_config('app.is_platform_owner','false',true);
  FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relrowsecurity AND c.relkind='r' LOOP
    IF t.relname = 'ledger_accounts' THEN
      EXECUTE 'SELECT count(*) FROM ledger_accounts WHERE tenant_id IS NOT NULL' INTO n;
    ELSE EXECUTE format('SELECT count(*) FROM public.%I', t.relname) INTO n; END IF;
    IF n > 0 THEN leaks := leaks || format('%s(%s) ', t.relname, n); END IF;
  END LOOP;
  IF leaks <> '' THEN RAISE EXCEPTION 'C3 FAIL: rows visible without tenant context: %', leaks; END IF;
  RAISE NOTICE 'C3 PASS: no tenant rows visible without a tenant context';
END $$;

-- C4: two tenants; A's data is invisible to B and B cannot write into A
BEGIN;
DO $$ DECLARE a uuid; b uuid; n bigint; BEGIN
  INSERT INTO tenants(legal_name,display_name,slug,status) VALUES('C4 A','C4 A','c4-a-'||substr(gen_random_uuid()::text,1,8),'active') RETURNING id INTO a;
  INSERT INTO tenants(legal_name,display_name,slug,status) VALUES('C4 B','C4 B','c4-b-'||substr(gen_random_uuid()::text,1,8),'active') RETURNING id INTO b;
  PERFORM set_config('app.tenant_id',a::text,true); PERFORM set_config('app.is_platform_owner','false',true);
  INSERT INTO contacts(tenant_id,phone_number,full_name) VALUES(a,'+233240000001','Tenant A contact');
  SELECT count(*) INTO n FROM wallets WHERE tenant_id=a; IF n <> 1 THEN RAISE EXCEPTION 'C4 FAIL: tenant A wallet not provisioned/visible (%)', n; END IF;
  PERFORM set_config('app.tenant_id',b::text,true);
  SELECT count(*) INTO n FROM contacts WHERE tenant_id=a; IF n <> 0 THEN RAISE EXCEPTION 'C4 FAIL: B can read A contacts'; END IF;
  SELECT count(*) INTO n FROM wallets WHERE tenant_id=a; IF n <> 0 THEN RAISE EXCEPTION 'C4 FAIL: B can read A wallet'; END IF;
  UPDATE contacts SET full_name='hijacked' WHERE tenant_id=a; GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'C4 FAIL: B updated A contacts'; END IF;
  DELETE FROM contacts WHERE tenant_id=a; GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'C4 FAIL: B deleted A contacts'; END IF;
  BEGIN
    INSERT INTO contacts(tenant_id,phone_number,full_name) VALUES(a,'+233240000002','planted by B');
    RAISE EXCEPTION 'C4 FAIL: B inserted a row owned by A';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('app.tenant_id',a::text,true);
  SELECT count(*) INTO n FROM contacts WHERE tenant_id=a AND full_name='Tenant A contact';
  IF n <> 1 THEN RAISE EXCEPTION 'C4 FAIL: A data altered by B'; END IF;
  RAISE NOTICE 'C4 PASS: cross-tenant read/update/delete/insert denied at database layer';
END $$;
ROLLBACK;

-- C5: tenant context is transaction-local (no leakage to the next pooled use)
BEGIN; SELECT set_config('app.tenant_id','00000000-0000-0000-0000-000000000001',true); COMMIT;
DO $$ BEGIN
  IF coalesce(current_setting('app.tenant_id',true),'') <> '' THEN RAISE EXCEPTION 'C5 FAIL: tenant context survived COMMIT'; END IF;
  RAISE NOTICE 'C5 PASS: SET LOCAL tenant context cleared at transaction end';
END $$;

-- C6: audit trail is append-only for the runtime role (INSERT allowed, mutation denied)
DO $$ BEGIN
  INSERT INTO audit_events(action,resource_type) VALUES('verification.c6','verification');
  BEGIN UPDATE audit_events SET action='tampered'; RAISE EXCEPTION 'C6 FAIL: UPDATE allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN DELETE FROM audit_events; RAISE EXCEPTION 'C6 FAIL: DELETE allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN TRUNCATE audit_events; RAISE EXCEPTION 'C6 FAIL: TRUNCATE allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RAISE NOTICE 'C6 PASS: runtime role cannot UPDATE/DELETE/TRUNCATE audit_events';
END $$;
\echo ALL DATABASE SECURITY CHECKS PASSED (C1-C6)
