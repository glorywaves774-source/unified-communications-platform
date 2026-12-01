import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { installTenantRlsContext, runWithTenantContext } from './tenant-context.js';

/* ------------------------------------------------------------------ *
 * Business hours (Ghana is GMT all year, so UTC is local time)          *
 * ------------------------------------------------------------------ */
export interface Hours { days: number[]; open: string; close: string; always_open?: boolean }
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function validHours(h: any): h is Hours {
  return h && typeof h === 'object' && Array.isArray(h.days) && h.days.every((d: unknown) => Number.isInteger(d) && (d as number) >= 1 && (d as number) <= 7)
    && new Set(h.days).size === h.days.length && HHMM.test(h.open) && HHMM.test(h.close) && h.open < h.close && (h.always_open === undefined || typeof h.always_open === 'boolean');
}
/** Days are ISO numbers: 1 = Monday … 7 = Sunday. */
export function isOpen(h: Hours, at: Date): boolean {
  if (h.always_open) return true;
  const day = at.getUTCDay() === 0 ? 7 : at.getUTCDay();
  const hm = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
  return h.days.includes(day) && hm >= h.open && hm < h.close;
}

export const CALL_ACTIONS = ['forward', 'ivr', 'queue', 'voicemail', 'announcement'] as const;
export type CallAction = typeof CALL_ACTIONS[number];
export interface CallInstruction { action: CallAction; to?: string; flowId?: string; queueId?: string; say?: string; record: boolean; open: boolean }
/** What the carrier should do with a call to this number at this moment. */
export function routeCall(sub: { open_action: CallAction; open_target: string | null; after_action: CallAction; after_target: string | null; hours: Hours; greeting: string; record_calls: boolean }, at: Date): CallInstruction {
  const open = isOpen(sub.hours, at);
  const action = open ? sub.open_action : sub.after_action; const target = open ? sub.open_target : sub.after_target;
  const base = { action, record: sub.record_calls || action === 'voicemail', open };
  if (action === 'forward') return { ...base, to: target || undefined };
  if (action === 'ivr') return { ...base, flowId: target || undefined };
  if (action === 'queue') return { ...base, queueId: target || undefined };
  return { ...base, say: sub.greeting };
}

export function addMonth(d: Date): Date {
  const n = new Date(d); const day = n.getUTCDate(); n.setUTCDate(1); n.setUTCMonth(n.getUTCMonth() + 1);
  n.setUTCDate(Math.min(day, new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0)).getUTCDate())); return n;
}

/* ------------------------------------------------------------------ *
 * Wallet charge (same double-entry pattern as POST /api/v1/usage)      *
 * ------------------------------------------------------------------ */
export async function chargeWallet(client: PoolClient, c: { tenantId: string; amount: number; unit: string; description: string; reference: string; userId?: string | null }): Promise<{ ok: true } | { ok: false; balance: number }> {
  if (c.amount <= 0) return { ok: true };
  const wallet = (await client.query(`SELECT w.*, COALESCE((SELECT SUM(jl.credit-jl.debit) FROM journal_lines jl WHERE jl.ledger_account_id=w.ledger_account_id),0)::numeric(18,2) AS balance
    FROM wallets w WHERE w.tenant_id=$1 AND w.status='active' FOR UPDATE`, [c.tenantId])).rows[0];
  if (!wallet || Number(wallet.balance) < c.amount) return { ok: false, balance: Number(wallet?.balance || 0) };
  const usage = (await client.query(`INSERT INTO usage_records(tenant_id,service,units,unit,unit_price,amount,status,external_reference,billed_at)
    VALUES($1,'numbers',1,$2,$3,$3,'billed',$4,now()) RETURNING id`, [c.tenantId, c.unit, c.amount, c.reference])).rows[0];
  const revenue = (await client.query(`SELECT id FROM ledger_accounts WHERE system_key='system:service-revenue'`)).rows[0];
  const entry = (await client.query(`INSERT INTO journal_entries(tenant_id,reference,entry_type,description,source_type,source_id,created_by) VALUES($1,$2,'usage',$3,'usage',$4,$5) RETURNING id`,
    [c.tenantId, `JE-${crypto.randomUUID().slice(0, 18).toUpperCase()}`, c.description.slice(0, 200), usage.id, c.userId || null])).rows[0];
  await client.query(`INSERT INTO journal_lines(journal_entry_id,ledger_account_id,debit,credit,description) VALUES ($1,$2,$3,0,'Wallet usage deduction'),($1,$4,0,$3,'Number rental revenue')`,
    [entry.id, wallet.ledger_account_id, c.amount, revenue.id]);
  return { ok: true };
}

/** Frees a rental: number goes into quarantine for 30 days before anyone else can rent it. */
export async function releaseRental(client: PoolClient, sub: { id: string; number_id: string; inbound_number_id: string | null }) {
  await client.query(`UPDATE tenant_numbers SET status='released', released_at=now(), inbound_number_id=NULL, updated_at=now() WHERE id=$1`, [sub.id]);
  await client.query(`UPDATE number_inventory SET status='quarantine', quarantine_until=now() + interval '30 days', updated_at=now() WHERE id=$1`, [sub.number_id]);
  if (sub.inbound_number_id) await client.query('DELETE FROM inbound_numbers WHERE id=$1', [sub.inbound_number_id]);
}

/**
 * Monthly renewals. Charges the wallet; if the balance is short the number is suspended (calls
 * stop routing) and retried each run; after 7 days suspended it is released. Also returns
 * numbers whose 30-day quarantine has ended to the available pool.
 */
export function runNumberRenewalsOnce(db: Pool, now = new Date()) {
  installTenantRlsContext(db); // idempotent; the caller may pass a fresh pool
  return runWithTenantContext({ tenantId: null, isPlatformOwner: true }, async () => {
    const client = await db.connect(); let renewed = 0, suspended = 0, released = 0, freed = 0;
    try {
      await client.query('BEGIN');
      freed = (await client.query(`UPDATE number_inventory SET status='available', quarantine_until=NULL, updated_at=now() WHERE status='quarantine' AND quarantine_until <= $1`, [now])).rowCount || 0;
      const due = (await client.query(`SELECT * FROM tenant_numbers WHERE status IN ('active','suspended') AND next_renewal_at <= $1 ORDER BY next_renewal_at LIMIT 200 FOR UPDATE SKIP LOCKED`, [now])).rows;
      for (const s of due) {
        await client.query('SAVEPOINT r');
        const charge = await chargeWallet(client, { tenantId: s.tenant_id, amount: Number(s.monthly_price), unit: 'month', description: `Number rental ${s.e164}`, reference: `number:${s.id}:${new Date(s.next_renewal_at).toISOString().slice(0, 10)}` });
        if (charge.ok) {
          let next = addMonth(new Date(s.next_renewal_at)); while (next <= now) next = addMonth(next);
          await client.query(`UPDATE tenant_numbers SET status='active', suspended_at=NULL, next_renewal_at=$2, updated_at=now() WHERE id=$1`, [s.id, next]); renewed++;
        } else if (s.status === 'active') {
          await client.query(`UPDATE tenant_numbers SET status='suspended', suspended_at=$2, updated_at=now() WHERE id=$1`, [s.id, now]); suspended++;
        } else if (new Date(s.suspended_at).getTime() <= now.getTime() - 7 * 86400_000) {
          await releaseRental(client, s); released++;
        }
        await client.query('RELEASE SAVEPOINT r');
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    return { renewed, suspended, released, freed };
  });
}
