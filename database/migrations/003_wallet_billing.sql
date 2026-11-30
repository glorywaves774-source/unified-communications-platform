-- M3 shared wallet, billing, pricing and usage metering
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','revenue','expense','equity')),
  currency CHAR(3) NOT NULL DEFAULT 'GHS',
  system_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_system_key ON ledger_accounts(system_key) WHERE system_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  ledger_account_id UUID NOT NULL UNIQUE REFERENCES ledger_accounts(id),
  currency CHAR(3) NOT NULL DEFAULT 'GHS',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  low_balance_threshold NUMERIC(18,2) NOT NULL DEFAULT 50.00 CHECK (low_balance_threshold >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pricing_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'GHS',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pricing_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pricing_plan_id UUID NOT NULL REFERENCES pricing_plans(id) ON DELETE CASCADE,
  service TEXT NOT NULL CHECK (service IN ('sms','voice','otp','api')),
  unit TEXT NOT NULL,
  unit_price NUMERIC(18,6) NOT NULL CHECK (unit_price >= 0),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  effective_to TIMESTAMPTZ,
  UNIQUE (pricing_plan_id, service, unit, effective_from)
);
CREATE TABLE IF NOT EXISTS tenant_pricing_plans (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  pricing_plan_id UUID NOT NULL REFERENCES pricing_plans(id),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES wallets(id),
  reference TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  provider_reference TEXT,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL DEFAULT 'GHS',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed','cancelled','refunded')),
  idempotency_key TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_created ON payments(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL UNIQUE,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('funding','usage','refund','adjustment')),
  description TEXT NOT NULL,
  source_type TEXT,
  source_id UUID,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  debit NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  description TEXT,
  CHECK ((debit = 0 AND credit > 0) OR (credit = 0 AND debit > 0))
);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(ledger_account_id);

CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed','cancelled')),
  reason TEXT,
  idempotency_key TEXT NOT NULL,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS usage_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  service TEXT NOT NULL CHECK (service IN ('sms','voice','otp','api')),
  units NUMERIC(18,4) NOT NULL CHECK (units > 0),
  unit TEXT NOT NULL,
  unit_price NUMERIC(18,6) NOT NULL CHECK (unit_price >= 0),
  amount NUMERIC(18,2) NOT NULL CHECK (amount >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','billed','failed')),
  external_reference TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  billed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_usage_tenant_created ON usage_records(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  provider_reference TEXT NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL,
  status TEXT NOT NULL DEFAULT 'matched' CHECK (status IN ('matched','mismatch','duplicate','rejected')),
  notes TEXT,
  reconciled_by UUID REFERENCES users(id),
  reconciled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing_config (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  base_currency CHAR(3) NOT NULL DEFAULT 'GHS',
  allow_negative_wallet BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO billing_config(id) VALUES(true) ON CONFLICT (id) DO NOTHING;

-- System accounts used for balanced journal entries. No live gateway is implied.
INSERT INTO ledger_accounts(tenant_id,code,name,account_type,currency,system_key)
VALUES
 (NULL,'SYSTEM_CASH_CLEARING','Payment gateway clearing','asset','GHS','system:cash-clearing'),
 (NULL,'SYSTEM_SERVICE_REVENUE','Communication service revenue','revenue','GHS','system:service-revenue')
ON CONFLICT (system_key) WHERE system_key IS NOT NULL DO NOTHING;

INSERT INTO pricing_plans(code,name,currency) VALUES('STANDARD_GH','Standard Ghana pricing','GHS') ON CONFLICT (code) DO NOTHING;
INSERT INTO permissions(code,description) VALUES
 ('wallet:read','Read wallet balance and statements'),
 ('wallet:manage','Manage wallet settings and adjustments'),
 ('billing:read','Read billing, payments and usage'),
 ('billing:manage','Manage billing operations and reconciliation'),
 ('pricing:read','Read applicable pricing'),
 ('pricing:manage','Manage pricing assignments'),
 ('usage:read','Read usage records'),
 ('usage:manage','Create and bill usage records')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='tenant_admin' AND p.code IN ('wallet:read','wallet:manage','billing:read','billing:manage','pricing:read','usage:read','usage:manage')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='platform_owner' AND p.code IN ('wallet:read','wallet:manage','billing:read','billing:manage','pricing:read','pricing:manage','usage:read','usage:manage')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION ensure_tenant_wallet() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acct UUID;
BEGIN
  INSERT INTO ledger_accounts(tenant_id,code,name,account_type,currency)
  VALUES(NEW.id,'CUSTOMER_WALLET','Customer prepaid wallet','liability','GHS')
  ON CONFLICT (tenant_id,code) DO UPDATE SET name=EXCLUDED.name
  RETURNING id INTO acct;
  INSERT INTO wallets(tenant_id,ledger_account_id,currency)
  VALUES(NEW.id,acct,'GHS') ON CONFLICT (tenant_id) DO NOTHING;
  INSERT INTO tenant_pricing_plans(tenant_id,pricing_plan_id)
  SELECT NEW.id,id FROM pricing_plans WHERE code='STANDARD_GH'
  ON CONFLICT (tenant_id) DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ensure_tenant_wallet ON tenants;
CREATE TRIGGER trg_ensure_tenant_wallet AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION ensure_tenant_wallet();

-- Backfill existing tenants from M1/M2.
INSERT INTO ledger_accounts(tenant_id,code,name,account_type,currency)
SELECT t.id,'CUSTOMER_WALLET','Customer prepaid wallet','liability','GHS'
FROM tenants t WHERE NOT EXISTS (SELECT 1 FROM ledger_accounts a WHERE a.tenant_id=t.id AND a.code='CUSTOMER_WALLET');
INSERT INTO wallets(tenant_id,ledger_account_id,currency)
SELECT t.id,a.id,'GHS' FROM tenants t JOIN ledger_accounts a ON a.tenant_id=t.id AND a.code='CUSTOMER_WALLET'
WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.tenant_id=t.id);
INSERT INTO tenant_pricing_plans(tenant_id,pricing_plan_id)
SELECT t.id,p.id FROM tenants t CROSS JOIN pricing_plans p WHERE p.code='STANDARD_GH'
ON CONFLICT (tenant_id) DO NOTHING;

CREATE OR REPLACE FUNCTION enforce_balanced_journal_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry_id UUID := COALESCE(NEW.journal_entry_id,OLD.journal_entry_id);
DECLARE debit_total NUMERIC(30,2);
DECLARE credit_total NUMERIC(30,2);
BEGIN
  SELECT COALESCE(SUM(debit),0),COALESCE(SUM(credit),0) INTO debit_total,credit_total FROM journal_lines WHERE journal_entry_id=entry_id;
  IF debit_total <> credit_total THEN
    RAISE EXCEPTION 'Journal entry % is not balanced: debits %, credits %',entry_id,debit_total,credit_total USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_balanced_journal_entry ON journal_lines;
CREATE CONSTRAINT TRIGGER trg_balanced_journal_entry
AFTER INSERT OR UPDATE OR DELETE ON journal_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_balanced_journal_entry();
