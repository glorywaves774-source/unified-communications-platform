-- Run as the MIGRATION login (can SET ROLE ucp_owner). Proves the append-only
-- trigger also stops the table owner, not only the runtime role's missing grants.
SET ROLE ucp_owner;
DO $$ BEGIN
  -- Ensure at least one row exists: on an empty table a row-level trigger never
  -- fires, which would make this check pass/fail vacuously (found in v13 clean-room run).
  INSERT INTO audit_events(action,resource_type) VALUES('verification.c7','verification');
  BEGIN UPDATE audit_events SET action='tampered' WHERE true; RAISE EXCEPTION 'C7 FAIL: owner UPDATE allowed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  BEGIN DELETE FROM audit_events WHERE true; RAISE EXCEPTION 'C7 FAIL: owner DELETE allowed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  BEGIN TRUNCATE audit_events; RAISE EXCEPTION 'C7 FAIL: owner TRUNCATE allowed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  RAISE NOTICE 'C7 PASS: append-only trigger blocks UPDATE/DELETE/TRUNCATE even for ucp_owner (superuser can still disable triggers)';
END $$;
RESET ROLE;
