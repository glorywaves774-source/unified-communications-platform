/**
 * One-time copy of all platform data from an old database into a NEW, freshly migrated one
 * (used to move the hosted preview off the free shared database onto its own paid database).
 *
 * Safety rules:
 *   - runs only when the target has no users and no tenants (a fresh database); otherwise it does nothing;
 *   - the source is only read (REPEATABLE READ READ ONLY snapshot);
 *   - source and target must have the same tables and columns, or nothing is copied;
 *   - everything happens in ONE target transaction: any error rolls the target back;
 *   - row counts are compared table by table before committing;
 *   - no row content is ever logged.
 *
 * Runs as ucp_owner (table owner) on both sides. User triggers (wallet auto-creation, audit
 * immutability, compliance evidence, journal balance) are switched off during the copy and back on
 * before commit; foreign keys are dropped and re-added, so every copied row is re-validated.
 */
import pg from 'pg';

type Ssl = pg.ClientConfig['ssl'];
export interface CopyResult { copied: boolean; reason: string; tables?: number; rows?: number }

const ident = (name: string) => '"' + name.replace(/"/g, '""') + '"';

const COLUMNS_SQL = `
  SELECT c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS column_type
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
  ORDER BY c.relname, a.attname`;

async function columnsByTable(client: pg.Client): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  for (const r of (await client.query(COLUMNS_SQL)).rows) {
    const list = map.get(r.table_name) ?? [];
    list.push(`${r.column_name}:${r.column_type}`);
    map.set(r.table_name, list);
  }
  return map;
}

export async function copyDatabaseIfFresh(
  sourceUrl: string, targetUrl: string,
  opts: { sourceSsl?: Ssl; targetSsl?: Ssl; batchSize?: number; log?: (m: string) => void } = {},
): Promise<CopyResult> {
  const log = opts.log ?? ((m: string) => console.log(`[db-copy] ${m}`));
  const batchSize = opts.batchSize ?? 500;
  const src = new pg.Client({ connectionString: sourceUrl, ssl: opts.sourceSsl });
  const dst = new pg.Client({ connectionString: targetUrl, ssl: opts.targetSsl });
  await src.connect();
  try {
    await dst.connect();
    try {
      for (const c of [src, dst]) {
        await c.query('SET ROLE ucp_owner');
        await c.query(`SET app.is_platform_owner = 'true'`);
      }
      const targetAccounts = Number((await dst.query('SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM tenants) AS n')).rows[0].n);
      if (targetAccounts > 0) return { copied: false, reason: 'target already has accounts; nothing copied' };

      await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const sourceUsers = Number((await src.query('SELECT count(*) AS n FROM users')).rows[0].n);
      if (sourceUsers === 0) { await src.query('ROLLBACK'); return { copied: false, reason: 'source has no accounts; nothing copied' }; }

      const srcCols = await columnsByTable(src);
      const dstCols = await columnsByTable(dst);
      const differences: string[] = [];
      for (const t of new Set([...srcCols.keys(), ...dstCols.keys()])) {
        if ((srcCols.get(t) ?? []).join(',') !== (dstCols.get(t) ?? []).join(',')) differences.push(t);
      }
      if (differences.length) throw new Error(`source and target schemas differ (${differences.length} table(s): ${differences.slice(0, 8).join(', ')}); nothing copied`);

      const tables = [...dstCols.keys()].sort();
      await dst.query('BEGIN');

      // Foreign keys: remember, drop, and re-add after the copy (re-validates every row).
      const fks = (await dst.query(`
        SELECT conrelid::regclass::text AS table_ref, conname, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`)).rows;
      for (const fk of fks) await dst.query(`ALTER TABLE ${fk.table_ref} DROP CONSTRAINT ${ident(fk.conname)}`);
      for (const t of tables) await dst.query(`ALTER TABLE public.${ident(t)} DISABLE TRIGGER USER`);
      // Remove the rows the migrations seeded into the fresh database; they are replaced by the source's rows.
      await dst.query(`TRUNCATE ${tables.map(t => `public.${ident(t)}`).join(', ')}`);

      let total = 0;
      for (const t of tables) {
        const cols = dstCols.get(t)!.map(c => ident(c.slice(0, c.indexOf(':'))));
        const colList = cols.join(', ');
        await src.query(`DECLARE copy_cursor NO SCROLL CURSOR FOR SELECT row_to_json(x)::text AS r FROM (SELECT ${colList} FROM public.${ident(t)}) x`);
        for (;;) {
          const batch = (await src.query(`FETCH ${batchSize} FROM copy_cursor`)).rows;
          if (!batch.length) break;
          // JSON text is passed through unparsed, so numbers keep their exact digits.
          const json = '[' + batch.map(b => b.r).join(',') + ']';
          await dst.query(`INSERT INTO public.${ident(t)} (${colList}) SELECT ${colList} FROM json_populate_recordset(NULL::public.${ident(t)}, $1::json)`, [json]);
          total += batch.length;
        }
        await src.query('CLOSE copy_cursor');
      }

      // Sequences continue from where the source left off.
      const seqs = (await src.query(`SELECT sequencename, last_value FROM pg_sequences WHERE schemaname = 'public'`)).rows;
      for (const s of seqs) {
        if (s.last_value === null) await dst.query(`ALTER SEQUENCE public.${ident(s.sequencename)} RESTART`);
        else await dst.query(`SELECT setval($1, $2, true)`, [`public.${ident(s.sequencename)}`, s.last_value]);
      }

      for (const t of tables) await dst.query(`ALTER TABLE public.${ident(t)} ENABLE TRIGGER USER`);
      for (const fk of fks) await dst.query(`ALTER TABLE ${fk.table_ref} ADD CONSTRAINT ${ident(fk.conname)} ${fk.def}`);

      // Verify every table before committing.
      const mismatched: string[] = [];
      for (const t of tables) {
        const a = Number((await src.query(`SELECT count(*) AS n FROM public.${ident(t)}`)).rows[0].n);
        const b = Number((await dst.query(`SELECT count(*) AS n FROM public.${ident(t)}`)).rows[0].n);
        if (a !== b) mismatched.push(`${t} (${a} vs ${b})`);
      }
      if (mismatched.length) throw new Error(`row counts differ after copy: ${mismatched.slice(0, 8).join(', ')}; nothing copied`);

      await dst.query('COMMIT');
      await src.query('COMMIT');
      log(`copied ${total} row(s) across ${tables.length} table(s); ${fks.length} foreign key(s) re-validated; ${seqs.length} sequence(s) carried over`);
      return { copied: true, reason: 'copied', tables: tables.length, rows: total };
    } finally {
      await dst.end().catch(() => {});
    }
  } finally {
    await src.end().catch(() => {});
  }
}
