-- M6 Voice Broadcasting & TTS: campaigns, TTS assets, targets, attempts and provider adapters.
CREATE TABLE IF NOT EXISTS tts_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, adapter_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('active','inactive','degraded')),
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tts_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider_id UUID REFERENCES tts_providers(id), text_content TEXT NOT NULL, voice TEXT NOT NULL DEFAULT 'default', language_code TEXT NOT NULL DEFAULT 'en-GH',
  format TEXT NOT NULL DEFAULT 'wav' CHECK (format IN ('wav','mp3','ogg')), status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','ready','failed')),
  provider_asset_id TEXT, storage_uri TEXT, duration_seconds INTEGER, error_message TEXT, created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tts_assets_tenant_created ON tts_assets(tenant_id,created_at DESC);
CREATE TABLE IF NOT EXISTS voice_broadcast_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT, message_text TEXT NOT NULL, audio_asset_id UUID REFERENCES tts_assets(id) ON DELETE SET NULL,
  provider_id UUID REFERENCES voice_providers(id), tts_provider_id UUID REFERENCES tts_providers(id),
  from_number TEXT NOT NULL, voice TEXT NOT NULL DEFAULT 'default', language_code TEXT NOT NULL DEFAULT 'en-GH',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','queued','running','paused','completed','cancelled','failed')),
  scheduled_at TIMESTAMPTZ, max_attempts INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 5), retry_delay_seconds INTEGER NOT NULL DEFAULT 300 CHECK (retry_delay_seconds >= 0),
  total_targets INTEGER NOT NULL DEFAULT 0, queued_attempts INTEGER NOT NULL DEFAULT 0, answered_attempts INTEGER NOT NULL DEFAULT 0, completed_attempts INTEGER NOT NULL DEFAULT 0, failed_attempts INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,name)
);
CREATE INDEX IF NOT EXISTS idx_voice_broadcast_campaigns_tenant_status ON voice_broadcast_campaigns(tenant_id,status,scheduled_at);
CREATE TABLE IF NOT EXISTS voice_broadcast_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID NOT NULL REFERENCES voice_broadcast_campaigns(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, contact_id UUID, phone_number TEXT NOT NULL, full_name TEXT,
  consent_status TEXT NOT NULL DEFAULT 'unknown', consent_source TEXT, opted_out_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(campaign_id,phone_number)
);
CREATE INDEX IF NOT EXISTS idx_voice_broadcast_targets_campaign ON voice_broadcast_targets(campaign_id);
CREATE TABLE IF NOT EXISTS voice_broadcast_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID NOT NULL REFERENCES voice_broadcast_campaigns(id) ON DELETE CASCADE, target_id UUID NOT NULL REFERENCES voice_broadcast_targets(id) ON DELETE CASCADE,
  call_id UUID REFERENCES voice_calls(id) ON DELETE SET NULL, attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number > 0),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','routing','ringing','answered','completed','busy','no_answer','failed','cancelled','skipped')),
  provider_call_id TEXT, failure_code TEXT, failure_reason TEXT, queued_at TIMESTAMPTZ NOT NULL DEFAULT now(), started_at TIMESTAMPTZ, answered_at TIMESTAMPTZ, ended_at TIMESTAMPTZ, duration_seconds INTEGER, next_retry_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(campaign_id,target_id,attempt_number)
);
CREATE INDEX IF NOT EXISTS idx_voice_broadcast_attempts_campaign_status ON voice_broadcast_attempts(campaign_id,status);
INSERT INTO tts_providers(code,name,adapter_type,status) VALUES ('mock-tts','Local Mock TTS Provider','mock','active') ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name,adapter_type=EXCLUDED.adapter_type,status='active';
INSERT INTO permissions(code,description) VALUES
 ('voice:broadcast:read','Read voice broadcast campaigns and analytics'),
 ('voice:broadcast:manage','Create, schedule, queue and manage voice broadcasts'),
 ('voice:tts:manage','Generate and manage text-to-speech assets')
ON CONFLICT(code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='tenant_admin' AND p.code IN ('voice:broadcast:read','voice:broadcast:manage','voice:tts:manage') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='developer' AND p.code IN ('voice:broadcast:read','voice:broadcast:manage','voice:tts:manage') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='analyst' AND p.code='voice:broadcast:read' ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='platform_owner' AND p.code IN ('voice:broadcast:read','voice:broadcast:manage','voice:tts:manage') ON CONFLICT DO NOTHING;
