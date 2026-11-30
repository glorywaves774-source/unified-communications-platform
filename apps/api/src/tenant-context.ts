import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResult } from 'pg';

export interface TenantRlsContext { tenantId: string | null; isPlatformOwner: boolean }
const storage = new AsyncLocalStorage<TenantRlsContext>();
const installed = new WeakSet<object>();
export const runWithTenantContext = <T>(context: TenantRlsContext, callback: () => T): T => storage.run(context, callback);
export const currentTenantContext = (): TenantRlsContext | undefined => storage.getStore();

/**
 * Adds transaction-local PostgreSQL settings to every API query made inside an
 * authenticated request. SET LOCAL is used so pooled connections cannot leak a
 * tenant context into the next request. Explicit transactions receive the same
 * settings immediately after BEGIN.
 */
export function installTenantRlsContext(pool: Pool): void {
  if (installed.has(pool)) return;
  installed.add(pool);
  const rawQuery = pool.query.bind(pool) as (...args: any[]) => Promise<QueryResult<any>>;
  const rawConnect = pool.connect.bind(pool) as () => Promise<PoolClient>;
  const applyContext = async (client: PoolClient, context: TenantRlsContext) => {
    await client.query("SELECT set_config('app.tenant_id',$1,true), set_config('app.is_platform_owner',$2,true)",
      [context.tenantId || '', context.isPlatformOwner ? 'true' : 'false']);
  };

  (pool as any).query = (...args: any[]) => {
    const context = storage.getStore();
    if (!context) return rawQuery(...args);
    return (async () => {
      const client = await rawConnect();
      try {
        await client.query('BEGIN');
        await applyContext(client, context);
        const result = await (client.query as (...queryArgs: any[]) => Promise<QueryResult<any>>)(...args);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
      } finally { client.release(); }
    })();
  };

  const rawConnectAny = pool.connect.bind(pool) as (...args: any[]) => any;
  // pg's own Pool.query() calls this.connect(callback). The callback form must be
  // passed through untouched, otherwise every unscoped query hangs forever
  // (defect found in v13 when the suite was first run against PostgreSQL).
  (pool as any).connect = (...args: any[]) => {
    if (typeof args[0] === 'function') return rawConnectAny(...args);
    return connectWithContext();
  };
  const connectWithContext = async () => {
    const client = await rawConnect();
    const context = storage.getStore();
    if (!context) return client;
    const originalClientQuery = client.query;
    const originalRelease = client.release;
    const boundQuery = originalClientQuery.bind(client) as (...queryArgs: any[]) => Promise<any>;
    (client as any).query = async (...queryArgs: any[]) => {
      const sql = typeof queryArgs[0] === 'string' ? queryArgs[0].trim().toUpperCase() : '';
      const result = await boundQuery(...queryArgs);
      if (sql === 'BEGIN' || sql.startsWith('BEGIN ')) await applyContext(client, context);
      return result;
    };
    // Restore the pristine client before it returns to the pool so a later
    // request can never inherit this request's tenant context.
    (client as any).release = (...releaseArgs: any[]) => {
      (client as any).query = originalClientQuery;
      (client as any).release = originalRelease;
      return (originalRelease as any).apply(client, releaseArgs);
    };
    return client;
  };
}
