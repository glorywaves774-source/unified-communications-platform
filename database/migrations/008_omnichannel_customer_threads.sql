CREATE TABLE IF NOT EXISTS omni_customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 display_name varchar(160) NOT NULL, email varchar(254), phone varchar(40), external_reference varchar(120), metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id, external_reference)
);
CREATE INDEX IF NOT EXISTS omni_customers_tenant_name_idx ON omni_customers(tenant_id, display_name);
CREATE TABLE IF NOT EXISTS omni_customer_identities (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 customer_id uuid NOT NULL REFERENCES omni_customers(id) ON DELETE CASCADE,
 channel varchar(20) NOT NULL CHECK(channel IN ('sms','voice','whatsapp','email','webchat')),
 address varchar(254) NOT NULL, verified_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id, channel, address)
);
CREATE TABLE IF NOT EXISTS omni_conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 customer_id uuid NOT NULL REFERENCES omni_customers(id), channel varchar(20) NOT NULL CHECK(channel IN ('sms','voice','whatsapp','email','webchat')),
 direction varchar(12) NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound','outbound')),
 subject varchar(240), status varchar(20) NOT NULL DEFAULT 'open' CHECK(status IN ('open','pending','resolved','closed')),
 priority smallint NOT NULL DEFAULT 3 CHECK(priority BETWEEN 1 AND 5), assigned_user_id uuid REFERENCES users(id),
 last_message_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS omni_conversations_tenant_recent_idx ON omni_conversations(tenant_id,last_message_at DESC);
CREATE TABLE IF NOT EXISTS omni_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 conversation_id uuid NOT NULL REFERENCES omni_conversations(id) ON DELETE CASCADE,
 channel varchar(20) NOT NULL CHECK(channel IN ('sms','voice','whatsapp','email','webchat')),
 direction varchar(12) NOT NULL CHECK(direction IN ('inbound','outbound','system')),
 body text NOT NULL CHECK(length(body) <= 10000), status varchar(20) NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','queued','accepted','delivered','read','failed')),
 provider_message_id varchar(180), sender_user_id uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS omni_messages_thread_idx ON omni_messages(tenant_id,conversation_id,created_at);
CREATE TABLE IF NOT EXISTS omni_conversation_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 conversation_id uuid NOT NULL REFERENCES omni_conversations(id) ON DELETE CASCADE,
 actor_user_id uuid REFERENCES users(id), event_type varchar(60) NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO permissions(code,description) VALUES
 ('omni:read','View omnichannel customers and conversations'),('omni:manage','Manage customers and conversations'),('omni:reply','Add messages to conversations'),('omni:admin','Administer omnichannel settings') ON CONFLICT(code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
 WHERE r.code IN ('tenant_admin','developer','analyst','platform_owner') AND p.code IN ('omni:read','omni:manage','omni:reply') ON CONFLICT DO NOTHING;
