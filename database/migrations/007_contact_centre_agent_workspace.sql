-- M7 Contact Centre & Agent Workspace
CREATE TABLE IF NOT EXISTS cc_queues (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 name TEXT NOT NULL, description TEXT, channel TEXT NOT NULL DEFAULT 'voice' CHECK(channel IN ('voice','sms','whatsapp','email','webchat')),
 strategy TEXT NOT NULL DEFAULT 'round_robin' CHECK(strategy IN ('round_robin','longest_idle','skills_based','manual')),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','archived')),
 max_wait_seconds INTEGER NOT NULL DEFAULT 300 CHECK(max_wait_seconds BETWEEN 1 AND 86400), created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(tenant_id,name));
CREATE TABLE IF NOT EXISTS cc_agents (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, display_name TEXT NOT NULL,
 presence TEXT NOT NULL DEFAULT 'offline' CHECK(presence IN ('offline','available','busy','break','wrap_up')),
 max_concurrent INTEGER NOT NULL DEFAULT 1 CHECK(max_concurrent BETWEEN 1 AND 20), last_presence_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(tenant_id,user_id));
CREATE TABLE IF NOT EXISTS cc_queue_agents (
 queue_id UUID NOT NULL REFERENCES cc_queues(id) ON DELETE CASCADE, agent_id UUID NOT NULL REFERENCES cc_agents(id) ON DELETE CASCADE,
 priority INTEGER NOT NULL DEFAULT 100, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(queue_id,agent_id));
CREATE TABLE IF NOT EXISTS cc_interactions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 queue_id UUID REFERENCES cc_queues(id) ON DELETE SET NULL, agent_id UUID REFERENCES cc_agents(id) ON DELETE SET NULL,
 contact_id UUID, channel TEXT NOT NULL CHECK(channel IN ('voice','sms','whatsapp','email','webchat')),
 direction TEXT NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound','outbound')),
 customer_name TEXT, customer_address TEXT, subject TEXT, status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','assigned','active','on_hold','wrap_up','completed','abandoned')),
 priority INTEGER NOT NULL DEFAULT 3 CHECK(priority BETWEEN 1 AND 5), source_reference TEXT, started_at TIMESTAMPTZ, answered_at TIMESTAMPTZ, ended_at TIMESTAMPTZ,
 disposition TEXT, notes TEXT, created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_cc_interactions_tenant_status ON cc_interactions(tenant_id,status,priority DESC,created_at);
CREATE INDEX IF NOT EXISTS idx_cc_interactions_agent ON cc_interactions(tenant_id,agent_id,status);
CREATE TABLE IF NOT EXISTS cc_interaction_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 interaction_id UUID NOT NULL REFERENCES cc_interactions(id) ON DELETE CASCADE, actor_user_id UUID REFERENCES users(id), event_type TEXT NOT NULL,
 details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
INSERT INTO permissions(code,description) VALUES
 ('cc:read','View contact centre queues, agents and interactions'),('cc:manage','Manage contact centre queues and agent assignments'),('cc:agent','Use agent workspace and manage assigned interactions'),('cc:supervise','Monitor and supervise contact centre operations') ON CONFLICT(code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code IN ('tenant_admin','developer','platform_owner') AND p.code IN ('cc:read','cc:manage','cc:agent','cc:supervise') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='analyst' AND p.code IN ('cc:read','cc:supervise') ON CONFLICT DO NOTHING;
