-- M11 F03: tenant row-level security foundation.
-- API requests set app.tenant_id and app.is_platform_owner transaction-locally.
-- The runtime database role MUST NOT own these tables and MUST NOT be superuser;
-- owner bypass remains possible until the separate least-privilege role rollout.

DO $$
DECLARE t record;
DECLARE using_expr text;
DECLARE check_expr text;
BEGIN
  FOR t IN
    SELECT c.table_schema, c.table_name
    FROM information_schema.columns c
    WHERE c.table_schema='public' AND c.column_name='tenant_id'
      AND c.table_name NOT IN ('tenants','tenant_memberships','audit_events')
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',t.table_schema,t.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I.%I',t.table_schema,t.table_name);
    using_expr := 'current_setting(''app.is_platform_owner'',true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'',true), '''')::uuid';
    -- Only the global chart-of-accounts rows are shared with tenant contexts.
    -- Nullable tenant IDs on other tables are platform-only, not globally visible.
    IF t.table_name = 'ledger_accounts' THEN
      using_expr := using_expr || ' OR tenant_id IS NULL';
    END IF;
    check_expr := 'current_setting(''app.is_platform_owner'',true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'',true), '''')::uuid';
    EXECUTE format('CREATE POLICY tenant_isolation_policy ON %I.%I USING (%s) WITH CHECK (%s)',
      t.table_schema,t.table_name,using_expr,check_expr);
  END LOOP;
END $$;

-- Tenant-owned child tables without a tenant_id inherit access from their parent.
ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON journal_lines;
CREATE POLICY tenant_isolation_policy ON journal_lines
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM journal_entries e WHERE e.id=journal_entry_id AND
   (e.tenant_id IS NULL OR e.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM journal_entries e WHERE e.id=journal_entry_id AND
   e.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE payment_reconciliations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON payment_reconciliations;
CREATE POLICY tenant_isolation_policy ON payment_reconciliations
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM payments p WHERE p.id=payment_id AND p.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM payments p WHERE p.id=payment_id AND p.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE contact_group_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON contact_group_members;
CREATE POLICY tenant_isolation_policy ON contact_group_members
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM contact_groups g JOIN contacts c ON c.id=contact_id
   WHERE g.id=group_id AND g.tenant_id=c.tenant_id AND g.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM contact_groups g JOIN contacts c ON c.id=contact_id
   WHERE g.id=group_id AND g.tenant_id=c.tenant_id AND g.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE sms_campaign_recipients ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON sms_campaign_recipients;
CREATE POLICY tenant_isolation_policy ON sms_campaign_recipients
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM sms_campaigns c WHERE c.id=campaign_id AND c.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM sms_campaigns c WHERE c.id=campaign_id AND c.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE sms_delivery_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON sms_delivery_receipts;
CREATE POLICY tenant_isolation_policy ON sms_delivery_receipts
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM sms_messages m WHERE m.id=message_id AND m.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM sms_messages m WHERE m.id=message_id AND m.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE voice_call_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON voice_call_events;
CREATE POLICY tenant_isolation_policy ON voice_call_events
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM voice_calls c WHERE c.id=call_id AND c.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM voice_calls c WHERE c.id=call_id AND c.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE voice_broadcast_attempts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON voice_broadcast_attempts;
CREATE POLICY tenant_isolation_policy ON voice_broadcast_attempts
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM voice_broadcast_campaigns c WHERE c.id=campaign_id AND c.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM voice_broadcast_campaigns c WHERE c.id=campaign_id AND c.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

ALTER TABLE cc_queue_agents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON cc_queue_agents;
CREATE POLICY tenant_isolation_policy ON cc_queue_agents
 USING (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM cc_queues q JOIN cc_agents a ON a.id=agent_id
   WHERE q.id=queue_id AND q.tenant_id=a.tenant_id AND q.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR EXISTS (
   SELECT 1 FROM cc_queues q JOIN cc_agents a ON a.id=agent_id
   WHERE q.id=queue_id AND q.tenant_id=a.tenant_id AND q.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid));

-- Reseller records are scoped to the reseller tenant, not customer tenant.
ALTER TABLE reseller_customers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON reseller_customers;
CREATE POLICY tenant_isolation_policy ON reseller_customers
 USING (current_setting('app.is_platform_owner',true)='true' OR reseller_tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR reseller_tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE reseller_price_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON reseller_price_rules;
CREATE POLICY tenant_isolation_policy ON reseller_price_rules
 USING (current_setting('app.is_platform_owner',true)='true' OR reseller_tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR reseller_tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE reseller_branding_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON reseller_branding_events;
CREATE POLICY tenant_isolation_policy ON reseller_branding_events
 USING (current_setting('app.is_platform_owner',true)='true' OR reseller_tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (current_setting('app.is_platform_owner',true)='true' OR reseller_tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
