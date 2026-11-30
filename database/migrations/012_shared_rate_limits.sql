-- M11 remediation: atomic shared rate-limit counters across API replicas.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count BIGINT NOT NULL CHECK (request_count > 0),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_expiry ON rate_limit_buckets(expires_at);
REVOKE ALL ON TABLE rate_limit_buckets FROM PUBLIC;
