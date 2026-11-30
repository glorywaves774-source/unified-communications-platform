-- M11: security and performance foundations. Safe to re-run.
CREATE TABLE IF NOT EXISTS security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
  source_ip INET,
  request_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_security_events_time ON security_events(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_tenant_time ON security_events(tenant_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_severity_time ON security_events(severity,occurred_at DESC);

-- Keep high-traffic tenant-scoped lookups index-supported.
CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON auth_sessions(user_id,expires_at DESC) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_refresh_hash ON auth_sessions(refresh_token_hash);
CREATE INDEX IF NOT EXISTS idx_tenant_memberships_user_status ON tenant_memberships(user_id,status,tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenants_status_created ON tenants(status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_created ON payments(tenant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_messages_tenant_created ON sms_messages(tenant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_voice_calls_tenant_created ON voice_calls(tenant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_omni_conversations_tenant_updated ON omni_conversations(tenant_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_occurred ON audit_events(occurred_at DESC);

-- Audit history is append-only through the application database role.
CREATE OR REPLACE FUNCTION prevent_audit_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only; UPDATE and DELETE are prohibited';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_audit_events_immutable ON audit_events;
CREATE TRIGGER trg_audit_events_immutable
BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_mutation();

INSERT INTO permissions(code,description) VALUES
 ('security:read','View security events and platform security posture'),
 ('security:manage','Manage security configuration'),
 ('audit:read','Read audit history')
ON CONFLICT(code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('platform_owner') AND p.code IN ('security:read','security:manage','audit:read')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('tenant_admin') AND p.code IN ('audit:read')
ON CONFLICT DO NOTHING;
