-- v17: competitive messaging features (parity with leading Ghanaian platforms):
-- contact profile fields + groups, templates with merge fields, scheduled and recurring
-- campaigns, birthday automation, unsubscribe links, developer API keys and an OTP API.

-- Contact profile fields used for personalisation and birthday automation.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS date_of_birth DATE;
CREATE INDEX IF NOT EXISTS idx_contacts_birthday ON contacts(tenant_id, (extract(month FROM date_of_birth)), (extract(day FROM date_of_birth))) WHERE date_of_birth IS NOT NULL;

-- Campaign scheduling, recurrence, templates and opt-out links.
ALTER TABLE sms_campaigns ADD COLUMN IF NOT EXISTS recurrence TEXT NOT NULL DEFAULT 'none';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sms_campaigns_recurrence_check') THEN
    ALTER TABLE sms_campaigns ADD CONSTRAINT sms_campaigns_recurrence_check CHECK (recurrence IN ('none','daily','weekly','biweekly','monthly'));
  END IF;
END $$;
ALTER TABLE sms_campaigns ADD COLUMN IF NOT EXISTS template_id UUID REFERENCES sms_templates(id) ON DELETE SET NULL;
ALTER TABLE sms_campaigns ADD COLUMN IF NOT EXISTS include_opt_out_link BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE sms_campaigns ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ;
ALTER TABLE sms_campaigns ADD COLUMN IF NOT EXISTS run_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_sms_campaigns_due ON sms_campaigns(scheduled_at) WHERE status='scheduled';
CREATE INDEX IF NOT EXISTS idx_sms_messages_queued ON sms_messages(created_at) WHERE status='queued';
-- API and OTP messages are not part of a campaign; mark their origin.
ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'campaign';
ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS api_key_id UUID;

-- Automated messages (birthday greetings). send_hour is in Ghana time (GMT, UTC+0).
CREATE TABLE IF NOT EXISTS sms_automations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('birthday')),
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  sender_id_id UUID NOT NULL REFERENCES sender_ids(id),
  send_hour SMALLINT NOT NULL DEFAULT 8 CHECK (send_hour BETWEEN 0 AND 23),
  include_opt_out_link BOOLEAN NOT NULL DEFAULT false,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
-- One run per automation per day, even with several API replicas.
CREATE TABLE IF NOT EXISTS sms_automation_runs (
  automation_id UUID NOT NULL REFERENCES sms_automations(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_date DATE NOT NULL,
  campaign_id UUID REFERENCES sms_campaigns(id) ON DELETE SET NULL,
  recipients INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (automation_id, run_date)
);

-- Developer API keys: only a SHA-256 hash is stored; the full key is shown once.
CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL UNIQUE,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  CHECK (scopes <@ ARRAY['sms:send','sms:read','otp:send','otp:verify']::text[] AND cardinality(scopes) > 0)
);
CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id);

-- OTP verifications: the code itself is never stored (HMAC only) and never logged.
CREATE TABLE IF NOT EXISTS otp_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  api_key_id UUID REFERENCES api_keys(id) ON DELETE SET NULL,
  phone_number TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'verification',
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ,
  message_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_otp_requests_phone ON otp_requests(tenant_id, phone_number, created_at DESC);

-- Row-level security for every new tenant table (same policy as migration 013).
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['sms_automations','sms_automation_runs','api_keys','otp_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation_policy ON %I USING (current_setting(''app.is_platform_owner'',true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'',true), '''')::uuid) WITH CHECK (current_setting(''app.is_platform_owner'',true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'',true), '''')::uuid)', t);
  END LOOP;
END $$;

-- API-key lookup happens before the tenant is known, so RLS would hide every key.
-- This owner-rights function returns only the matching active key's identity, by hash.
CREATE OR REPLACE FUNCTION api_key_identity(p_hash text)
RETURNS TABLE(key_id uuid, tenant_id uuid, scopes text[]) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT k.id, k.tenant_id, k.scopes FROM api_keys k
  JOIN tenants t ON t.id = k.tenant_id AND t.status = 'active'
  WHERE k.key_hash = p_hash AND k.revoked_at IS NULL
$$;
REVOKE ALL ON FUNCTION api_key_identity(text) FROM PUBLIC;

-- Public unsubscribe links carry a signed contact id; the contact row is updated with
-- owner rights only through this narrow function (no tenant context exists for a public visitor).
CREATE OR REPLACE FUNCTION unsubscribe_contact(p_contact uuid)
RETURNS TABLE(phone_masked text, organisation text) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE contacts SET consent_status='opted_out', opted_out_at=COALESCE(opted_out_at, now()), consent_source='unsubscribe_link', updated_at=now()
   WHERE id = p_contact;
  RETURN QUERY SELECT overlay(c.phone_number placing repeat('*', greatest(length(c.phone_number)-7,0)) from 5 for greatest(length(c.phone_number)-7,0)), t.display_name
    FROM contacts c JOIN tenants t ON t.id=c.tenant_id WHERE c.id = p_contact;
END $$;
REVOKE ALL ON FUNCTION unsubscribe_contact(uuid) FROM PUBLIC;

INSERT INTO permissions(code,description) VALUES
 ('api_keys:manage','Create and revoke developer API keys'),
 ('sms:automations','Manage automated messages such as birthday greetings')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('tenant_admin','platform_owner') AND p.code IN ('api_keys:manage','sms:automations')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='developer' AND p.code='api_keys:manage'
ON CONFLICT DO NOTHING;
