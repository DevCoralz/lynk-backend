import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

// Keep DATE columns as plain 'YYYY-MM-DD' strings instead of Date objects.
pg.types.setTypeParser(1082, (value) => value);

/** Owner connection: migrations and pre-auth lookups only. Bypasses RLS, so never read user data through it. */
export const systemPool = new Pool({ connectionString: config.databaseUrl, max: 5 });

/** App connection as `lynk_app`: RLS limits every query to the current `app.user_id`. */
export const appPool = new Pool({ connectionString: config.appDatabaseUrl, max: 10 });

/** Runs `fn` in a transaction scoped to `userId`; SET LOCAL keeps the context off the pooled connection. */
export async function withUser<T>(
  userId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await appPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['app.user_id', userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function closePools(): Promise<void> {
  await Promise.all([systemPool.end(), appPool.end()]);
}
