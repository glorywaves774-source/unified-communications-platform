-- 020: Virtual numbers. The platform holds a pool of phone numbers (geographic, toll-free,
-- mobile-range) obtained from carriers / the NCA numbering plan. Organisations rent numbers,
-- choose how calls are handled (forward, IVR, queue, voicemail, announcement) with business
-- hours, and receive texts on SMS-capable numbers. Nothing is seeded here: numbers must be
-- real allocations entered by the Platform Owner (preview test numbers are flagged is_test).

/* Platform-owned pool. No tenant_id: tenants never read it directly; the API returns only
   available numbers (number, type, region, capabilities, price) to customers. */
CREATE TABLE IF NOT EXISTS number_inventory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  e164 TEXT NOT NULL UNIQUE CHECK (e164 ~ '^\+[1-9][0-9]{7,14}$'),
  number_type TEXT NOT NULL CHECK (number_type IN ('geographic','toll_free','mobile','national')),
  region TEXT,                                   -- e.g. Greater Accra, Ashanti
  capabilities TEXT[] NOT NULL CHECK (capabilities <@ ARRAY['voice','sms']::text[] AND cardinality(capabilities) > 0),
  source TEXT,                                   -- carrier / allocation reference
  monthly_price NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (monthly_price >= 0),
  setup_price NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (setup_price >= 0),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','assigned','quarantine','retired')),
  quarantine_until TIMESTAMPTZ,
  is_test BOOLEAN NOT NULL DEFAULT false,         -- preview/test numbers: never dialled, clearly labelled
  added_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_number_inventory_available ON number_inventory(status, number_type, region);

/* An organisation's rental of a number, with its call-handling settings. */
CREATE TABLE IF NOT EXISTS tenant_numbers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number_id UUID NOT NULL REFERENCES number_inventory(id),
  e164 TEXT NOT NULL,
  label TEXT,
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 5 AND 300),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','released')),
  monthly_price NUMERIC(18,2) NOT NULL DEFAULT 0,
  next_renewal_at TIMESTAMPTZ NOT NULL,
  suspended_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  -- Call handling while open, and after hours.
  open_action TEXT NOT NULL DEFAULT 'voicemail' CHECK (open_action IN ('forward','ivr','queue','voicemail','announcement')),
  open_target TEXT,                              -- phone number, IVR flow id or queue id
  after_action TEXT NOT NULL DEFAULT 'voicemail' CHECK (after_action IN ('forward','ivr','queue','voicemail','announcement')),
  after_target TEXT,
  hours JSONB NOT NULL DEFAULT '{"days":[1,2,3,4,5],"open":"08:00","close":"17:00","always_open":false}'::jsonb,
  greeting TEXT NOT NULL DEFAULT 'Thank you for calling. Please leave a message after the tone.' CHECK (length(greeting) BETWEEN 1 AND 500),
  record_calls BOOLEAN NOT NULL DEFAULT false,
  inbound_number_id UUID REFERENCES inbound_numbers(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- A number has at most one live rental.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_numbers_live ON tenant_numbers(number_id) WHERE status IN ('active','suspended');
CREATE INDEX IF NOT EXISTS idx_tenant_numbers_tenant ON tenant_numbers(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_numbers_renewal ON tenant_numbers(next_renewal_at) WHERE status IN ('active','suspended');

DO $$ BEGIN
  ALTER TABLE tenant_numbers ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON tenant_numbers;
  CREATE POLICY tenant_isolation_policy ON tenant_numbers USING (current_setting('app.is_platform_owner',true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id',true), '')::uuid)
    WITH CHECK (current_setting('app.is_platform_owner',true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id',true), '')::uuid);
END $$;

-- Number rental is billed through the wallet like other usage.
ALTER TABLE usage_records DROP CONSTRAINT IF EXISTS usage_records_service_check;
ALTER TABLE usage_records ADD CONSTRAINT usage_records_service_check CHECK (service IN ('sms','voice','otp','api','numbers'));

/* Incoming calls arrive before the organisation is known. */
CREATE OR REPLACE FUNCTION virtual_number_route(p_e164 text)
RETURNS TABLE(subscription_id uuid, tenant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT n.id, n.tenant_id FROM tenant_numbers n JOIN tenants t ON t.id=n.tenant_id AND t.status='active'
  WHERE n.e164 = p_e164 AND n.status = 'active'
$$;
REVOKE ALL ON FUNCTION virtual_number_route(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION voice_call_for_provider_id(p_provider_call_id text)
RETURNS TABLE(call_id uuid, tenant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT c.id, c.tenant_id FROM voice_calls c WHERE c.provider_call_id = p_provider_call_id ORDER BY c.created_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION voice_call_for_provider_id(text) FROM PUBLIC;

INSERT INTO permissions(code,description) VALUES
 ('numbers:manage','Rent, configure and release virtual numbers'),
 ('numbers:inventory','Manage the platform pool of phone numbers (Platform Owner)')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('tenant_admin','platform_owner') AND p.code='numbers:manage'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='platform_owner' AND p.code='numbers:inventory'
ON CONFLICT DO NOTHING;

INSERT INTO compliance_requirements(code,title,authority,category,description,services,blocks_launch)
VALUES ('NCA-NUMBER-ASSIGNMENT','Confirm NCA rules for assigning numbers to customers (numbering allocation, subscriber registration, porting)','National Communications Authority','licensing',
 'Virtual numbers are rented to customer organisations. Confirm the numbering allocation or carrier agreement each number comes from, the subscriber-registration (KYC) duties for business numbers, and any quarantine/porting rules before numbers are assigned commercially.',
 ARRAY['voice','sms','numbers'],true)
ON CONFLICT (code) DO NOTHING;
