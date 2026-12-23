import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const migrationDir = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');
const databaseUrl = process.env.DATABASE_URL;
const dryRun = process.argv.includes('--dry-run');
if (!databaseUrl) throw new Error('DATABASE_URL is required.');

const client = new Client({ connectionString: databaseUrl, application_name: 'hyperfya-db-migrate' });
const advisoryLockId = '728451902';
let connected = false;
let lockAcquired = false;

try {
  await client.connect();
  connected = true;
  await client.query('SELECT pg_advisory_lock($1::bigint)', [advisoryLockId]);
  lockAcquired = true;

  const ledger = await client.query("SELECT to_regclass('public.schema_migrations') AS table_name");
  const applied = ledger.rows[0].table_name
    ? await client.query('SELECT version, checksum FROM public.schema_migrations')
    : { rows: [] };
  const appliedByVersion = new Map(applied.rows.map((row) => [row.version, row.checksum]));

  const files = (await readdir(migrationDir))
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (!files.length) throw new Error('No versioned SQL migrations were found.');

  for (const filename of appliedByVersion.keys()) {
    if (!files.includes(filename)) throw new Error(`Applied migration is missing: ${filename}`);
  }
  const pendingMigrations = [];
  for (const filename of files) {
    const sql = await readFile(resolve(migrationDir, filename), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (appliedByVersion.has(filename)) {
      if (appliedByVersion.get(filename) !== checksum) throw new Error(`Applied migration was modified: ${filename}`);
      console.log(`Already applied: ${filename}`);
      continue;
    }

    // Preserve historical checksums: strip only the existing outer transaction wrapper.
    const body = /^\s*BEGIN;([\s\S]+)COMMIT;\s*$/i.exec(sql)?.[1];
    if (!body?.trim() || /\b(?:BEGIN|COMMIT|ROLLBACK|ABORT|SAVEPOINT|END|PREPARE)\b/i.test(body)) {
      throw new Error(`Expected one BEGIN/COMMIT wrapper and transaction-free migration body: ${filename}`);
    }
    pendingMigrations.push({ filename, checksum, body });
  }
  if (!dryRun && !ledger.rows[0].table_name && pendingMigrations.length) {
    await client.query(`CREATE TABLE public.schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  }

  for (const { filename, checksum, body } of pendingMigrations) {
    if (dryRun) {
      console.log(`Would apply: ${filename}`);
      continue;
    }
    console.log(`Applying: ${filename}`);
    try {
      await client.query('BEGIN');
      await client.query(body);
      await client.query('INSERT INTO public.schema_migrations(version, checksum) VALUES($1, $2)', [filename, checksum]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Migration failed: ${filename}: ${error.message}`, { cause: error });
    }
    console.log(`Applied: ${filename}`);
  }
  console.log(dryRun ? `Dry run complete; ${pendingMigrations.length} migration(s) pending. No schema changes were made.` : 'Migration run complete.');
} finally {
  if (connected) {
    if (lockAcquired) await client.query('SELECT pg_advisory_unlock($1::bigint)', [advisoryLockId]).catch(() => {});
    await client.end().catch(() => {});
  }
}
