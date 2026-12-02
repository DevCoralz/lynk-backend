import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

/**
 * Owner connection.
 *
 * Used only for operations that cannot have a user context yet:
 * migrations, login credential lookup, refresh-token rotation, reset-code
 * lookup. It bypasses RLS because it owns the tables - never use it to read
 * user data on behalf of a caller.
 */
export const systemPool = new Pool({ connectionString: config.databaseUrl, max: 5 });

/**
 * Application connection, logged in as the restricted `lynk_app` role.
 *
 * RLS applies to every statement here, so a query can only ever touch rows
 * belonging to the `app.user_id` set for the current transaction.
 */
export const appPool = new Pool({ connectionString: config.appDatabaseUrl, max: 10 });

/**
 * Runs `fn` inside a transaction whose RLS context is the given user.
 * `set_config(..., true)` is SET LOCAL: it cannot leak to the next
 * transaction that reuses this pooled connection.
 */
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
