-- M2 authentication and multi-tenancy
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON users (lower(email));
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_owner BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_session_id UUID REFERENCES auth_sessions(id),
  ip_address INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);

INSERT INTO permissions(code, description) VALUES
 ('tenant:read','Read tenant information'),
 ('tenant:update','Update tenant information'),
 ('members:read','Read tenant memberships'),
 ('members:manage','Manage tenant memberships'),
 ('communications:read','Read communications resources'),
 ('communications:manage','Manage communications resources'),
 ('reports:read','Read analytics and reports'),
 ('developer:manage','Manage API integrations')
ON CONFLICT (code) DO NOTHING;

-- Assign least-privilege permissions to the four M2 roles.
INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='tenant_admin'
AND p.code IN ('tenant:read','tenant:update','members:read','members:manage','communications:read','communications:manage','reports:read','developer:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='developer'
AND p.code IN ('tenant:read','communications:read','communications:manage','developer:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='analyst'
AND p.code IN ('tenant:read','communications:read','reports:read')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='platform_owner'
ON CONFLICT DO NOTHING;

