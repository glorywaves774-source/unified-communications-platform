-- v20: real SMS providers (Arkesel, Hubtel) and Paystack mobile-money collections.
-- A provider row only becomes usable when the API has its credentials (see apps/api/src/sms-providers.ts);
-- without them the adapter is not registered and the provider is reported as unavailable.
INSERT INTO sms_providers(code,name,adapter_type,status) VALUES
  ('arkesel','Arkesel','arkesel','active'),
  ('hubtel','Hubtel','hubtel','active')
ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, adapter_type=EXCLUDED.adapter_type;

-- When the platform last asked the provider about this message (Hubtel has no delivery callback, so its
-- delivery status is fetched; Arkesel calls back instead).
ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS receipt_checked_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_sms_messages_receipt_poll ON sms_messages(provider_id, submitted_at) WHERE status = 'accepted';

-- When the platform last asked the payment provider about a pending collection (missed-webhook recovery).
ALTER TABLE collections ADD COLUMN IF NOT EXISTS provider_checked_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_collections_pending_provider ON collections(provider_code, created_at) WHERE status = 'pending';
