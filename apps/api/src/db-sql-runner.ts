import './env.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';

/**
 * Runs a repository SQL file through node-postgres so Windows users do not need
 * the psql CLI. psql meta-commands (lines starting with a backslash) are skipped.
 * usage: tsx src/db-sql-runner.ts <ENV_VAR_WITH_URL> <path-from-repo-root>
 */
const [envVar, file] = process.argv.slice(2);
const url = envVar ? process.env[envVar] : undefined;
if (!envVar || !file) throw new Error('usage: db-sql-runner <ENV_VAR> <sql-file>');
if (!url) throw new Error(`${envVar} is not set (see .env.example).`);
const sql = (await readFile(resolve(process.cwd(), '../..', file), 'utf8'))
  .split('\n').filter(line => !line.trimStart().startsWith('\\')).join('\n');
const client = new pg.Client({ connectionString: url });
client.on('notice', n => console.log(n.message));
await client.connect();
try {
  await client.query(sql);
  console.log(`${file}: completed successfully.`);
} catch (error: any) {
  console.error(`${file}: FAILED - ${error.message}`);
  process.exitCode = 1;
} finally { await client.end(); }
