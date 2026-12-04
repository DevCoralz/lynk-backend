/**
 * Webhook retry worker test: an undelivered update that was queued for a
 * webhook is retried by retryPendingWebhooks until the bot acknowledges it,
 * and each retry pass is counted so the worker stops at the attempt cap.
 *
 * Boots its own throw-away Postgres and stubs global fetch, so no external
 * services are needed.
 *
 *   npm run build && node test/webhook-retry.test.mjs
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);

let passed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`  FAIL ${name}${detail ? ` -> ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pgretry-'));
const dbPort = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port: dbPort,
  persistent: false,
});

let admin;
let closePools;
const realFetch = globalThis.fetch;

try {
  console.log('> starting embedded Postgres');
  await db.initialise();
  await db.start();
  await db.createDatabase('lynk');

  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${dbPort}/lynk`;
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: ownerUrl,
    APP_DATABASE_URL: `postgres://lynk_app:lynk_app_test@127.0.0.1:${dbPort}/lynk`,
    JWT_SECRET: 'retry_test_secret_0123456789abcdef0123',
    BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*',
    PUBLIC_APP_URL: 'http://localhost:3000',
  });

  console.log('> applying migrations');
  await execFileAsync(process.execPath, [join(root, 'dist/shared/db/migrate.js')], {
    cwd: root,
    env: process.env,
  });

  admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_test'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');

  const { retryPendingWebhooks } = await import('../dist/workers/webhook-delivery.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  closePools = poolModule.closePools;

  console.log('\nseed');
  const owner = (
    await admin.query(
      `INSERT INTO users (name, email, password_hash, username, profile_setup_completed)
       VALUES ('Retry Owner', 'retry.owner@example.com', 'x', 'retry_owner', true)
       RETURNING id`,
    )
  ).rows[0].id;

  const botUser = (
    await admin.query(
      `INSERT INTO users (name, email, password_hash, username, profile_setup_completed, is_bot)
       VALUES ('Retry Bot', 'retry.bot@example.com', 'x', 'retry_bot', true, true)
       RETURNING id`,
    )
  ).rows[0].id;

  const botId = (
    await admin.query(
      `INSERT INTO bots (user_id, owner_id, username, name, token_hash, webhook_url, webhook_secret)
       VALUES ($1, $2, 'retry_bot', 'Retry Bot', $3, 'https://hooks.example.test/retry', 'retry-secret')
       RETURNING id`,
      [botUser, owner, 'a'.repeat(64)],
    )
  ).rows[0].id;

  // Fresh undelivered update: one delivery pass already happened (the inline
  // attempt when the update was queued), so the worker still owns up to four.
  const pending = (
    await admin.query(
      `INSERT INTO bot_updates (bot_id, payload, delivery_attempts)
       VALUES ($1, $2::jsonb, 1) RETURNING update_id`,
      [botId, JSON.stringify({ update_id: 1, message: { text: 'retry me' } })],
    )
  ).rows[0].update_id;

  // Already at the pass cap: the worker must leave it alone.
  const capped = (
    await admin.query(
      `INSERT INTO bot_updates (bot_id, payload, delivery_attempts)
       VALUES ($1, $2::jsonb, 5) RETURNING update_id`,
      [botId, JSON.stringify({ update_id: 2, message: { text: 'give up' } })],
    )
  ).rows[0].update_id;

  console.log('\nretry pass');
  const calls = [];
  let attempt = 0;
  globalThis.fetch = async (url, options) => {
    attempt += 1;
    calls.push({ url: String(url), options });
    // First HTTP call fails, the next one succeeds.
    if (attempt === 1) throw new Error('bot unreachable');
    return { ok: true, status: 200 };
  };

  const result = await retryPendingWebhooks();
  check('one update was attempted', result.attempted === 1, result);
  check('the update was delivered', result.delivered === 1, result);
  check(
    'the failure was followed by a successful retry',
    calls.length === 2,
    calls.map((call) => call.url),
  );
  check(
    'the webhook url comes from the bot row',
    calls[0]?.url === 'https://hooks.example.test/retry',
    calls[0]?.url,
  );

  const rows = (
    await admin.query(
      'SELECT update_id, delivered_at, delivery_attempts FROM bot_updates ORDER BY update_id',
    )
  ).rows;
  const pendingRow = rows.find((row) => String(row.update_id) === String(pending));
  const cappedRow = rows.find((row) => String(row.update_id) === String(capped));

  check('the delivered update has delivered_at set', pendingRow?.delivered_at !== null, pendingRow);
  check(
    'the retry pass is counted in delivery_attempts',
    pendingRow?.delivery_attempts === 2,
    pendingRow,
  );

  console.log('\nattempt cap');
  check('the capped update stays undelivered', cappedRow?.delivered_at === null, cappedRow);
  check('the capped update is not counted again', cappedRow?.delivery_attempts === 5, cappedRow);

  const idle = await retryPendingWebhooks();
  check('a second pass has nothing left to do', idle.attempted === 0, idle);
  check('the capped update is never sent', calls.length === 2, calls.length);
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  globalThis.fetch = realFetch;
  await closePools?.().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length)
    console.log(`failures:\n${failures.map((name) => `  - ${name}`).join('\n')}`);
  process.exit(failures.length ? 1 : 0);
}
