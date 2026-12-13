import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const migrationDir = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');
const databaseUrl = process.env.DATABASE_URL;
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
  await client.query(\`CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )\`);

  const files = (await readdir(migrationDir))
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (!files.length) throw new Error('No versioned SQL migrations were found.');

  for (const filename of files) {
    const sql = await readFile(resolve(migrationDir, filename), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existing = await client.query('SELECT checksum FROM schema_migrations WHERE version = $1', [filename]);
    if (existing.rowCount) {
      if (existing.rows[0].checksum !== checksum) throw new Error(\`Applied migration was modified: \${filename}\`);
      console.log(\`Already applied: \${filename}\`);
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
} finally {
  if (connected) {
    if (lockAcquired) await client.query('SELECT pg_advisory_unlock($1::bigint)', [advisoryLockId]).catch(() => {});
    await client.end().catch(() => {});
  }
}
