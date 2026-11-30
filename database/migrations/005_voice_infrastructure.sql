-- M5 Voice infrastructure: providers, SIP trunks/accounts, endpoints, call routes and call records.
CREATE TABLE IF NOT EXISTS voice_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  adapter_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('active','inactive','degraded')),
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sip_trunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  provider_id UUID NOT NULL REFERENCES voice_providers(id),
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 5060 CHECK (port BETWEEN 1 AND 65535),
  transport TEXT NOT NULL DEFAULT 'udp' CHECK (transport IN ('udp','tcp','tls')),
  username TEXT,
  credential_ciphertext TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','suspended','error')),
  direction TEXT NOT NULL DEFAULT 'both' CHECK (direction IN ('inbound','outbound','both')),
  max_concurrency INTEGER NOT NULL DEFAULT 10 CHECK (max_concurrency > 0),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE INDEX IF NOT EXISTS idx_sip_trunks_tenant_status ON sip_trunks(tenant_id,status);

CREATE TABLE IF NOT EXISTS sip_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  trunk_id UUID REFERENCES sip_trunks(id) ON DELETE SET NULL,
  extension TEXT NOT NULL,
  display_name TEXT NOT NULL,
  auth_username TEXT NOT NULL,
  auth_secret_ciphertext TEXT,
  status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('inactive','registered','unregistered','suspended')),
  last_registered_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, extension),
  UNIQUE (tenant_id, auth_username)
);
CREATE INDEX IF NOT EXISTS idx_sip_endpoints_tenant_status ON sip_endpoints(tenant_id,status);

CREATE TABLE IF NOT EXISTS voice_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  pattern TEXT NOT NULL,
  destination TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,name)
);
CREATE INDEX IF NOT EXISTS idx_voice_routes_lookup ON voice_routes(tenant_id,direction,enabled,priority);

CREATE TABLE IF NOT EXISTS voice_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider_id UUID REFERENCES voice_providers(id),
  trunk_id UUID REFERENCES sip_trunks(id) ON DELETE SET NULL,
  endpoint_id UUID REFERENCES sip_endpoints(id) ON DELETE SET NULL,
  route_id UUID REFERENCES voice_routes(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  from_number TEXT NOT NULL,
  to_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','routing','ringing','answered','completed','failed','busy','no_answer','cancelled')),
  provider_call_id TEXT,
  failure_code TEXT,
  failure_reason TEXT,
  started_at TIMESTAMPTZ,
  answered_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_voice_calls_tenant_created ON voice_calls(tenant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_voice_calls_provider_id ON voice_calls(provider_id,provider_call_id);

CREATE TABLE IF NOT EXISTS voice_call_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES voice_calls(id) ON DELETE CASCADE,
  provider_id UUID REFERENCES voice_providers(id),
  event_type TEXT NOT NULL,
  provider_event_id TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_voice_call_events_call_time ON voice_call_events(call_id,occurred_at DESC);

INSERT INTO voice_providers(code,name,adapter_type,status)
VALUES ('mock','Local Mock Voice Provider','mock','active')
ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name,adapter_type=EXCLUDED.adapter_type;

INSERT INTO permissions(code,description) VALUES
 ('voice:read','Read voice infrastructure and call records'),
 ('voice:manage','Manage SIP trunks, endpoints and routes'),
 ('voice:call','Create and control test voice calls'),
 ('voice:admin','Manage platform voice providers')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='tenant_admin' AND p.code IN ('voice:read','voice:manage','voice:call') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='developer' AND p.code IN ('voice:read','voice:call') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='analyst' AND p.code='voice:read' ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='platform_owner' AND p.code IN ('voice:read','voice:manage','voice:call','voice:admin') ON CONFLICT DO NOTHING;
