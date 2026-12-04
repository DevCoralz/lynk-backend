import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { systemPool, closePools } from './pool.js';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'migrations');

async function migrate(): Promise<void> {
  await systemPool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).sort();
  const { rows } = await systemPool.query<{ version: string }>(
    'SELECT version FROM schema_migrations',
  );
  const applied = new Set(rows.map((row) => row.version));

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`skip   ${file}`);
      continue;
    }

    const sql = await readFile(join(migrationsDir, file), 'utf8');
    const client = await systemPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`apply  ${file}`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      console.error(`failed ${file}`);
      throw error;
    } finally {
      client.release();
    }
  }
}

migrate()
  .then(() => closePools())
  .then(() => console.log('migrations complete'))
  .catch(async (error) => {
    console.error(error);
    await closePools().catch(() => undefined);
    process.exit(1);
  });
