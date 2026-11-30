CREATE TABLE IF NOT EXISTS ivr_flows (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 name varchar(160) NOT NULL, description varchar(1000), status varchar(20) NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
 active_version integer NOT NULL DEFAULT 0, draft_definition jsonb NOT NULL DEFAULT '{}'::jsonb, created_by uuid REFERENCES users(id), updated_by uuid REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,name)
);
CREATE INDEX IF NOT EXISTS ivr_flows_tenant_status_idx ON ivr_flows(tenant_id,status,updated_at DESC);
CREATE TABLE IF NOT EXISTS ivr_flow_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 flow_id uuid NOT NULL REFERENCES ivr_flows(id) ON DELETE CASCADE, version integer NOT NULL,
 definition jsonb NOT NULL, published_by uuid REFERENCES users(id), published_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(flow_id,version), UNIQUE(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS ivr_executions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 flow_id uuid NOT NULL REFERENCES ivr_flows(id) ON DELETE CASCADE, flow_version_id uuid NOT NULL REFERENCES ivr_flow_versions(id),
 call_id uuid REFERENCES voice_calls(id) ON DELETE SET NULL, caller_number varchar(40), status varchar(20) NOT NULL DEFAULT 'simulated' CHECK(status IN ('simulated','completed','failed')),
 input_digits varchar(32), result jsonb NOT NULL DEFAULT '{}'::jsonb, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS ivr_executions_tenant_recent_idx ON ivr_executions(tenant_id,started_at DESC);
CREATE TABLE IF NOT EXISTS ivr_execution_steps (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 execution_id uuid NOT NULL REFERENCES ivr_executions(id) ON DELETE CASCADE, node_id varchar(80) NOT NULL,
 node_type varchar(24) NOT NULL, outcome varchar(40) NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO permissions(code,description) VALUES
 ('ivr:read','View IVR flows and executions'),('ivr:manage','Create and edit IVR flows'),('ivr:publish','Publish IVR flow versions'),('ivr:simulate','Run IVR flow simulations'),('ivr:admin','Administer IVR settings') ON CONFLICT(code) DO NOTHING;
INSERT INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
 WHERE r.code IN ('tenant_admin','developer','analyst','platform_owner') AND p.code IN ('ivr:read','ivr:manage','ivr:publish','ivr:simulate') ON CONFLICT DO NOTHING;
