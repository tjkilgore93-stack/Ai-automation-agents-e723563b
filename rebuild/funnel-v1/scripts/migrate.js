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
  if (!dryRun && !ledger.rows[0].table_name) {
    await client.query(\`CREATE TABLE schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )\`);
  }

  const applied = ledger.rows[0].table_name
    ? await client.query('SELECT version, checksum FROM schema_migrations')
    : { rows: [] };
  const appliedByVersion = new Map(applied.rows.map((row) => [row.version, row.checksum]));

  const files = (await readdir(migrationDir))
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (!files.length) throw new Error('No versioned SQL migrations were found.');

  let pending = 0;
  for (const filename of files) {
    const sql = await readFile(resolve(migrationDir, filename), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existingChecksum = appliedByVersion.get(filename);
    if (existingChecksum) {
      if (existingChecksum !== checksum) throw new Error(\`Applied migration was modified: \${filename}\`);
      console.log(\`Already applied: \${filename}\`);
      continue;
    }

    pending += 1;
    if (dryRun) {
      console.log(\`Would apply: \${filename}\`);
      continue;
    }

    console.log(\`Applying: \${filename}\`);
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations(version, checksum) VALUES($1, $2)', [filename, checksum]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(\`Migration failed: \${filename}: \${error.message}\`, { cause: error });
    }
    console.log(\`Applied: \${filename}\`);
  }
  console.log(dryRun ? \`Dry run complete; \${pending} migration(s) pending. No schema changes were made.\` : 'Migration run complete.');
} finally {
  if (connected) {
    if (lockAcquired) await client.query('SELECT pg_advisory_unlock($1::bigint)', [advisoryLockId]).catch(() => {});
    await client.end().catch(() => {});
  }
}
