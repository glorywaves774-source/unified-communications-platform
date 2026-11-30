-- M10 reseller and white-label foundation. Customer tenants remain independently isolated.
CREATE TABLE IF NOT EXISTS reseller_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
 status varchar(20) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','suspended','rejected')),
 legal_name varchar(180) NOT NULL, contact_email varchar(254) NOT NULL,
 brand_name varchar(120), logo_url varchar(1000), support_email varchar(254), custom_domain varchar(253),
 approved_by uuid REFERENCES users(id), approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reseller_customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reseller_tenant_id uuid NOT NULL REFERENCES reseller_accounts(tenant_id) ON DELETE CASCADE,
 customer_tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
 created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(reseller_tenant_id,customer_tenant_id)
);
CREATE INDEX IF NOT EXISTS reseller_customers_parent_idx ON reseller_customers(reseller_tenant_id,created_at DESC);
CREATE TABLE IF NOT EXISTS reseller_price_rules (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reseller_tenant_id uuid NOT NULL REFERENCES reseller_accounts(tenant_id) ON DELETE CASCADE,
 customer_tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
 service_code varchar(40) NOT NULL CHECK(service_code IN ('sms','voice','voice_broadcast','otp')),
 currency char(3) NOT NULL DEFAULT 'GHS', upstream_cost_minor bigint NOT NULL CHECK(upstream_cost_minor>=0),
 customer_price_minor bigint NOT NULL CHECK(customer_price_minor>=upstream_cost_minor),
 active boolean NOT NULL DEFAULT true, created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(customer_tenant_id IS NULL OR customer_tenant_id<>reseller_tenant_id)
);
CREATE INDEX IF NOT EXISTS reseller_price_rules_lookup_idx ON reseller_price_rules(reseller_tenant_id,customer_tenant_id,service_code,active);
CREATE TABLE IF NOT EXISTS reseller_branding_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reseller_tenant_id uuid NOT NULL REFERENCES reseller_accounts(tenant_id) ON DELETE CASCADE,
 actor_user_id uuid REFERENCES users(id), changed_fields jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO permissions(code,description) VALUES
 ('reseller:read','View reseller account and customer portfolio'),
 ('reseller:apply','Apply for reseller status and manage reseller settings'),
 ('reseller:customers','Create and manage reseller customer tenants'),
 ('reseller:pricing','Manage reseller customer pricing rules'),
 ('reseller:admin','Review reseller applications') ON CONFLICT(code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
 WHERE r.code='tenant_admin' AND p.code IN ('reseller:read','reseller:apply','reseller:customers','reseller:pricing') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
 WHERE r.code='analyst' AND p.code='reseller:read' ON CONFLICT DO NOTHING;
