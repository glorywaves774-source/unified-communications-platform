-- M11 G09 (v14): email verification, password reset and TOTP multi-factor authentication.
-- These are identity tables (no tenant_id), protected at the API layer like users/auth_sessions.
-- Every secret is stored hashed (tokens, recovery codes) or encrypted (TOTP seeds).

-- Single-use, expiring account tokens. Only the SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS user_action_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('email_verification','password_reset')),
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,               -- address the token was sent to; must still match on use
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  requested_ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_action_tokens_user ON user_action_tokens(user_id, purpose) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_action_tokens_expiry ON user_action_tokens(expires_at);

-- TOTP enrolment. secret_ciphertext is AES-256-GCM (key outside the database).
CREATE TABLE IF NOT EXISTS user_mfa_totp (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','active')),
  last_used_step BIGINT,              -- replay protection: a code's time step can be used once
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  enabled_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);

-- Short-lived login challenge issued after a correct password when MFA is on.
CREATE TABLE IF NOT EXISTS mfa_login_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  requested_ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mfa_login_challenges_expiry ON mfa_login_challenges(expires_at);

-- Delivery record. body_text is stored ONLY for the local/test 'outbox' transport
-- (production refuses that transport); SMTP rows keep metadata only.
CREATE TABLE IF NOT EXISTS email_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT,
  purpose TEXT NOT NULL,
  transport TEXT NOT NULL CHECK (transport IN ('outbox','smtp')),
  sent_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_to ON email_outbox(lower(to_address), created_at DESC);

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
