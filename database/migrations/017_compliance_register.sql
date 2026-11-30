-- v16: regulatory and commercial readiness register (master spec section 14).
-- Platform-level records (no tenant_id): only the Platform Owner can read or change them (API layer).
-- Seeded requirements start as 'not_started'. Nothing is ever pre-marked as approved:
-- 'approved' requires a reference number, an approval date and at least one evidence record.

CREATE TABLE IF NOT EXISTS compliance_requirements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  authority TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('licensing','data_protection','interconnection','payments','consumer_protection','operations')),
  description TEXT NOT NULL,
  services TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started','in_preparation','submitted','under_review','approved','rejected','not_applicable')),
  reference_number TEXT,
  submitted_at DATE,
  approved_at DATE,
  expires_at DATE,
  responsible_officer TEXT,
  notes TEXT,
  blocks_launch BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT approved_needs_reference CHECK (status <> 'approved' OR (reference_number IS NOT NULL AND approved_at IS NOT NULL)),
  CONSTRAINT not_applicable_needs_reason CHECK (status <> 'not_applicable' OR length(coalesce(notes,'')) >= 20),
  CONSTRAINT expiry_after_approval CHECK (expires_at IS NULL OR approved_at IS NULL OR expires_at > approved_at)
);

CREATE TABLE IF NOT EXISTS compliance_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id UUID NOT NULL REFERENCES compliance_requirements(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  document_reference TEXT NOT NULL,      -- where the signed document is kept (register, drive path, archive id)
  document_sha256 TEXT CHECK (document_sha256 IS NULL OR document_sha256 ~ '^[0-9a-f]{64}$'),
  added_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_compliance_evidence_req ON compliance_evidence(requirement_id);

CREATE TABLE IF NOT EXISTS compliance_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id UUID NOT NULL REFERENCES compliance_requirements(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  owner TEXT,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_compliance_actions_req ON compliance_actions(requirement_id, status);

-- Approval can only stand while evidence exists (checked on every status change).
CREATE OR REPLACE FUNCTION enforce_compliance_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' AND NOT EXISTS (SELECT 1 FROM compliance_evidence e WHERE e.requirement_id = NEW.id) THEN
    RAISE EXCEPTION 'A requirement cannot be marked approved without at least one evidence record'
      USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_compliance_evidence ON compliance_requirements;
CREATE TRIGGER trg_compliance_evidence BEFORE INSERT OR UPDATE ON compliance_requirements
  FOR EACH ROW EXECUTE FUNCTION enforce_compliance_evidence();

-- Seed: the nine items the master specification lists as "confirm before commercial operation".
-- Wording deliberately says "confirm": the exact licence categories must come from the authorities/counsel.
INSERT INTO compliance_requirements(code,title,authority,category,description,services) VALUES
 ('NCA-SERVICES','Confirm NCA authorisation for each intended service','National Communications Authority (NCA)','licensing',
  'Confirm with the NCA (and legal counsel) which authorisation or licence each service needs, then apply and obtain it.','{sms,voice,ivr,contact_centre,api}'),
 ('NCA-SMS-AGGREGATION','Confirm legal requirements for SMS aggregation and messaging gateways','National Communications Authority (NCA)','licensing',
  'Confirm whether operating as an SMS aggregator/reseller of operator capacity needs specific authorisation, sender-ID rules and content obligations.','{sms,otp}'),
 ('NCA-VOICE-IVR','Confirm requirements for voice broadcasting, IVR and cloud telephony','National Communications Authority (NCA)','licensing',
  'Confirm authorisation and conduct rules for automated voice calls, IVR and hosted telephony, including calling-hour and consent rules.','{voice,ivr,contact_centre}'),
 ('NCA-NUMBERING','Confirm arrangements for virtual numbers and numbering resources','National Communications Authority (NCA)','licensing',
  'Confirm how numbers may be obtained (direct allocation or via an authorised carrier) and the conditions of use.','{voice,ivr,contact_centre}'),
 ('CARRIER-AGREEMENTS','Sign carrier and SIP interconnection agreements','Upstream operators / aggregators','interconnection',
  'Execute commercial agreements with authorised operators, SMS aggregators and SIP trunk providers before any live traffic.','{sms,voice,otp}'),
 ('DPC-REGISTRATION','Complete Data Protection Commission registration and compliance','Data Protection Commission (DPC)','data_protection',
  'Register as a data controller/processor as required, appoint a data protection supervisor if required, and document lawful bases and retention.','{all}'),
 ('PAYMENT-MERCHANT','Obtain payment gateway merchant approval','Payment gateway (e.g. Paystack or Hubtel)','payments',
  'Complete merchant onboarding with the chosen gateway, including KYC, before accepting real payments. Configure live keys only after approval.','{wallet}'),
 ('CONSENT-OPTOUT','Implement and evidence consent, opt-out and record-retention controls','Internal (legal and compliance)','consumer_protection',
  'Confirm the platform consent, opt-out, suppression and retention controls meet applicable consumer and electronic communications rules; keep evidence.','{sms,voice}'),
 ('EQUIPMENT-NETWORK','Verify equipment and network requirements','National Communications Authority (NCA)','operations',
  'Confirm whether any equipment type approval or network/hosting requirements apply (for example SIP infrastructure or data location).','{voice}')
ON CONFLICT (code) DO NOTHING;

INSERT INTO permissions(code,description) VALUES
 ('compliance:read','Read the regulatory readiness register'),
 ('compliance:manage','Update regulatory readiness requirements, evidence and actions')
ON CONFLICT (code) DO NOTHING;
