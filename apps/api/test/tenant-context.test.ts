import { describe, expect, it } from 'vitest';
import { currentTenantContext, runWithTenantContext } from '../src/tenant-context.js';

describe('tenant request context', () => {
  it('keeps tenant identity isolated across asynchronous execution', async () => {
    const results = await Promise.all([
      runWithTenantContext({ tenantId: 'tenant-a', isPlatformOwner: false }, async () => {
        await Promise.resolve();
        return currentTenantContext()?.tenantId;
      }),
      runWithTenantContext({ tenantId: 'tenant-b', isPlatformOwner: false }, async () => {
        await Promise.resolve();
        return currentTenantContext()?.tenantId;
      })
    ]);
    expect(results).toEqual(['tenant-a', 'tenant-b']);
    expect(currentTenantContext()).toBeUndefined();
  });
});
