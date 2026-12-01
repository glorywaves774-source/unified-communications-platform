-- 019: Two-way SMS (inbound numbers, keywords, inbox), programmable USSD apps,
-- and payment collection (invoices with instalments, payment links, collections ledger).
-- Modelled on features offered by Ghanaian platforms (Hubtel, Arkesel, mNotify).
-- Real short codes, USSD codes and mobile-money collection require MNO / PSP agreements;
-- until then the 'mock' providers are used and nothing reaches a real network or wallet.

/* ---------------- Two-way SMS ---------------- */
CREATE TABLE IF NOT EXISTS inbound_numbers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number TEXT NOT NULL,                      -- short code (e.g. 1402) or long number (+233...)
  is_shared BOOLEAN NOT NULL DEFAULT false,  -- shared short code: messages route by keyword only
  label TEXT,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT inbound_numbers_number_check CHECK (number ~ '^\+?[0-9]{3,15}$')
);
-- A dedicated number belongs to exactly one organisation.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbound_numbers_dedicated ON inbound_numbers(number) WHERE NOT is_shared;
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbound_numbers_tenant ON inbound_numbers(tenant_id, number);

CREATE TABLE IF NOT EXISTS sms_keywords (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbound_number_id UUID NOT NULL REFERENCES inbound_numbers(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  keyword TEXT NOT NULL CHECK (keyword ~ '^[A-Z0-9]{2,20}$'),
  action TEXT NOT NULL CHECK (action IN ('auto_reply','join_group','inbox_only')),
  reply_message TEXT CHECK (reply_message IS NULL OR length(reply_message) BETWEEN 1 AND 480),
  reply_sender_id UUID REFERENCES sender_ids(id),
  group_id UUID REFERENCES contact_groups(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT sms_keywords_reserved CHECK (keyword NOT IN ('STOP','END','UNSUBSCRIBE','OPTOUT','START','HELP')),
  CONSTRAINT sms_keywords_group_needed CHECK (action <> 'join_group' OR group_id IS NOT NULL)
);
-- A keyword on a number is owned by one organisation (shared short codes are split by keyword).
CREATE UNIQUE INDEX IF NOT EXISTS uq_sms_keywords_number_keyword ON sms_keywords(number, keyword);

CREATE TABLE IF NOT EXISTS sms_inbound (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  from_number TEXT NOT NULL,
  to_number TEXT NOT NULL,
  body TEXT NOT NULL,
  keyword TEXT,
  keyword_id UUID REFERENCES sms_keywords(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  action_taken TEXT NOT NULL,
  reply_message_id UUID REFERENCES sms_messages(id) ON DELETE SET NULL,
  provider_message_id TEXT,
  simulated BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sms_inbound_tenant ON sms_inbound(tenant_id, received_at DESC);

/* ---------------- Programmable USSD ---------------- */
CREATE TABLE IF NOT EXISTS ussd_apps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  service_code TEXT NOT NULL CHECK (service_code ~ '^\*[0-9]{2,4}(\*[0-9]{1,5})*#$'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused')),
  definition JSONB NOT NULL,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
-- Only one live app per USSD code across the platform.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ussd_apps_live_code ON ussd_apps(service_code) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS ussd_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id UUID NOT NULL REFERENCES ussd_apps(id) ON DELETE CASCADE,
  provider_session_id TEXT NOT NULL,
  msisdn TEXT NOT NULL,
  node_id TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  steps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','timed_out')),
  simulated BOOLEAN NOT NULL DEFAULT false,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (app_id, provider_session_id)
);
CREATE INDEX IF NOT EXISTS idx_ussd_sessions_tenant ON ussd_sessions(tenant_id, started_at DESC);

/* ---------------- Payment collection ---------------- */
CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  public_code TEXT NOT NULL UNIQUE CHECK (public_code ~ '^[A-Za-z0-9]{10,16}$'),
  customer_name TEXT NOT NULL CHECK (length(customer_name) BETWEEN 2 AND 120),
  customer_phone TEXT,
  customer_email TEXT,
  description TEXT NOT NULL CHECK (length(description) BETWEEN 2 AND 500),
  currency TEXT NOT NULL DEFAULT 'GHS' CHECK (currency = 'GHS'),
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 1 AND amount <= 1000000),
  amount_paid NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  allow_installments BOOLEAN NOT NULL DEFAULT false,
  min_installment NUMERIC(14,2) CHECK (min_installment IS NULL OR min_installment >= 1),
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','partially_paid','paid','cancelled')),
  sent_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_number),
  CONSTRAINT invoices_not_overpaid CHECK (amount_paid <= amount)
);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant ON invoices(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  public_code TEXT NOT NULL UNIQUE CHECK (public_code ~ '^[A-Za-z0-9]{10,16}$'),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  description TEXT,
  currency TEXT NOT NULL DEFAULT 'GHS' CHECK (currency = 'GHS'),
  amount NUMERIC(14,2) CHECK (amount IS NULL OR (amount >= 1 AND amount <= 1000000)),  -- NULL: payer enters the amount
  min_amount NUMERIC(14,2) NOT NULL DEFAULT 1 CHECK (min_amount >= 1),
  active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_links_tenant ON payment_links(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('invoice','link','ussd')),
  invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
  link_id UUID REFERENCES payment_links(id) ON DELETE SET NULL,
  ussd_session_id UUID REFERENCES ussd_sessions(id) ON DELETE SET NULL,
  payer_phone TEXT NOT NULL,
  payer_name TEXT,
  network TEXT NOT NULL CHECK (network IN ('mtn','telecel','airteltigo')),
  currency TEXT NOT NULL DEFAULT 'GHS',
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 1 AND amount <= 1000000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','successful','failed')),
  provider_code TEXT NOT NULL,
  provider_reference TEXT NOT NULL UNIQUE,
  failure_reason TEXT,
  receipt_message_id UUID REFERENCES sms_messages(id) ON DELETE SET NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_collections_tenant ON collections(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_collections_payer ON collections(tenant_id, payer_phone) WHERE status = 'successful';

-- Row-level security for every new tenant table (same policy as migration 013).
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inbound_numbers','sms_keywords','sms_inbound','ussd_apps','ussd_sessions','invoices','payment_links','collections'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation_policy ON %I USING (current_setting(''app.is_platform_owner'',true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'',true), '''')::uuid) WITH CHECK (current_setting(''app.is_platform_owner'',true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'',true), '''')::uuid)', t);
  END LOOP;
END $$;

/* ---- Pre-tenant routing. Inbound traffic (SMS, USSD, public payment pages) arrives before
   the organisation is known; these owner-rights functions return only the routing key. ---- */
CREATE OR REPLACE FUNCTION route_inbound_sms(p_number text, p_keyword text)
RETURNS TABLE(tenant_id uuid, keyword_id uuid, dedicated boolean) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  (SELECT k.tenant_id, k.id, false FROM sms_keywords k JOIN tenants t ON t.id=k.tenant_id AND t.status='active'
     WHERE k.number = p_number AND k.keyword = p_keyword AND k.enabled LIMIT 1)
  UNION ALL
  (SELECT n.tenant_id, NULL::uuid, true FROM inbound_numbers n JOIN tenants t ON t.id=n.tenant_id AND t.status='active'
     WHERE n.number = p_number AND NOT n.is_shared LIMIT 1)
$$;
REVOKE ALL ON FUNCTION route_inbound_sms(text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION ussd_app_for_code(p_code text)
RETURNS TABLE(app_id uuid, tenant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT a.id, a.tenant_id FROM ussd_apps a JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
  WHERE a.service_code = p_code AND a.status = 'active'
$$;
REVOKE ALL ON FUNCTION ussd_app_for_code(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION payment_target(p_code text)
RETURNS TABLE(kind text, target_id uuid, tenant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT 'invoice', i.id, i.tenant_id FROM invoices i JOIN tenants t ON t.id=i.tenant_id AND t.status='active' WHERE i.public_code = p_code
  UNION ALL
  SELECT 'link', l.id, l.tenant_id FROM payment_links l JOIN tenants t ON t.id=l.tenant_id AND t.status='active' WHERE l.public_code = p_code
$$;
REVOKE ALL ON FUNCTION payment_target(text) FROM PUBLIC;

-- Provider payment callbacks identify a payment only by the provider reference.
CREATE OR REPLACE FUNCTION collection_for_reference(p_reference text)
RETURNS TABLE(collection_id uuid, tenant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT c.id, c.tenant_id FROM collections c WHERE c.provider_reference = p_reference
$$;
REVOKE ALL ON FUNCTION collection_for_reference(text) FROM PUBLIC;

INSERT INTO permissions(code,description) VALUES
 ('sms:inbound','Read the SMS inbox and manage inbound numbers and keywords'),
 ('ussd:manage','Build, publish and test USSD applications'),
 ('payments:collect','Create invoices and payment links and view collections')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('tenant_admin','platform_owner') AND p.code IN ('sms:inbound','ussd:manage','payments:collect')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='developer' AND p.code='ussd:manage'
ON CONFLICT DO NOTHING;

-- Collecting money for organisations is a regulated payment service in Ghana.
INSERT INTO compliance_requirements(code,title,authority,category,description,services,blocks_launch)
VALUES ('BOG-PAYMENT-COLLECTION','Confirm Bank of Ghana position on collecting payments for customers (licence or licensed partner)','Bank of Ghana','payments',
 'Invoices, payment links and USSD payments collect money on behalf of customer organisations. Confirm whether a PSP licence is required or whether a licensed partner (e.g. a licensed payment service provider) will hold and settle the funds.',ARRAY['payments','ussd'],true)
ON CONFLICT (code) DO NOTHING;
