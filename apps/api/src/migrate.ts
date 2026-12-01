import './env.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const connectionString = process.env.DATABASE_MIGRATION_URL;
if (!connectionString) throw new Error('DATABASE_MIGRATION_URL is required to run migrations. Use a dedicated migration identity, never the API runtime credentials.');
const pool = new Pool({ connectionString });
try {
  for (const file of ['001_foundation.sql', '002_auth_multitenancy.sql', '003_wallet_billing.sql', '004_sms_engine.sql', '005_voice_infrastructure.sql', '006_voice_broadcasting_tts.sql', '007_contact_centre_agent_workspace.sql', '008_omnichannel_customer_threads.sql', '009_ivr_call_flows.sql', '010_reseller_white_label.sql', '011_security_performance.sql', '012_shared_rate_limits.sql', '013_tenant_row_level_security.sql', '014_audit_immutability.sql', '015_tenant_provisioning_security_definer.sql', '016_account_security.sql', '017_compliance_register.sql', '018_messaging_features.sql', '019_two_way_ussd_collections.sql', '020_virtual_numbers.sql', '021_real_providers.sql']) {
    const sql = await readFile(resolve(process.cwd(), '../../database/migrations', file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('SET ROLE ucp_owner');
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('COMMIT');
      console.log(`${file} applied successfully.`);
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally {
      try { await client.query('RESET ROLE'); } catch {}
      client.release();
    }
  }
} catch (error) {
  console.error('Migration failed:', error);
  process.exitCode = 1;
} finally { await pool.end(); }
