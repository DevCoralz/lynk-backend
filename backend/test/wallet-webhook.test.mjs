/**
 * Chain webhook deposit idempotency.
 *
 * Two concurrent deliveries of the same confirmed on-chain transaction (same
 * `tx_hash`) must credit the wallet exactly once. The idempotency check used to
 * sit outside the transaction that moved the balance, so both deliveries could
 * see "no such transaction" and both credit. It now claims the hash inside the
 * transaction through the unique index on `chain_webhook_events`.
 *
 * Boots its own throw-away Postgres and drives the real Fastify app over HTTP,
 * so the HMAC signature check on the route is exercised too.
 *
 *   npm run build && node test/wallet-webhook.test.mjs
 */
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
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
const WEBHOOK_SECRET = 'chain_webhook_test_secret_0123456789';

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

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pgchain-'));
const dbPort = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port: dbPort,
  persistent: false,
});

let app;
let admin;
let closePools;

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
    JWT_SECRET: 'chain_webhook_test_secret_0123456789abcdef',
    BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*',
    PUBLIC_APP_URL: 'http://localhost:3000',
    CHAIN_WEBHOOK_SECRET: WEBHOOK_SECRET,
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

  const HASH = '0x' + 'ab'.repeat(32);
  const OTHER_HASH = '0x' + 'cd'.repeat(32);
  const ADDRESS = '0x' + '11'.repeat(20);

  console.log('\nseed');
  const userId = (
    await admin.query(
      `INSERT INTO users (name, email, password_hash, username, profile_setup_completed)
       VALUES ('Chain Owner', 'chain.owner@example.com', 'x', 'chain_owner', true)
       RETURNING id`,
    )
  ).rows[0].id;

  const walletId = (
    await admin.query(
      `INSERT INTO wallets (user_id, chain, address, encrypted_private_key)
       VALUES ($1, 'ethereum', $2, 'x')
       RETURNING id`,
      [userId, ADDRESS],
    )
  ).rows[0].id;

  await admin.query(
    `INSERT INTO wallet_balances (wallet_id, asset_symbol, balance)
     VALUES ($1, 'ETH', 0)`,
    [walletId],
  );

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });

  const bodyFor = (hash, amount) =>
    JSON.stringify({ tx_hash: hash, to: ADDRESS, amount, asset: 'ETH', status: 'confirmed' });

  const deliver = (body) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/chain/ethereum',
      payload: body,
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': createHmac('sha256', WEBHOOK_SECRET)
          .update(body, 'utf8')
          .digest('hex'),
      },
    });

  const balanceNow = async () => {
    const { rows } = await admin.query(
      'SELECT balance FROM wallet_balances WHERE wallet_id = $1 AND asset_symbol = $2',
      [walletId, 'ETH'],
    );
    return Number(rows[0]?.balance ?? 0);
  };
  const txCount = async (hash) => {
    const { rows } = await admin.query(
      'SELECT count(*)::int AS c FROM wallet_transactions WHERE chain_tx_hash = $1',
      [hash],
    );
    return rows[0].c;
  };

  console.log('\nsignature');
  const unsigned = await app.inject({
    method: 'POST',
    url: '/api/v1/webhooks/chain/ethereum',
    payload: bodyFor(HASH, '12.5'),
    headers: { 'content-type': 'application/json' },
  });
  check('an unsigned delivery is rejected', unsigned.statusCode === 401, unsigned.body);
  check('nothing was credited by the rejected delivery', (await balanceNow()) === 0);

  console.log('\nconcurrent duplicate delivery');
  const body = bodyFor(HASH, '12.5');
  const [first, second] = await Promise.all([deliver(body), deliver(body)]);

  check('first delivery accepted', first.statusCode === 204, first.body);
  check('second delivery accepted', second.statusCode === 204, second.body);
  check('the wallet was credited exactly once', (await balanceNow()) === 12.5, {
    balance: await balanceNow(),
  });
  check('exactly one transaction row for the hash', (await txCount(HASH)) === 1, {
    count: await txCount(HASH),
  });

  const claims = await admin.query(
    'SELECT count(*)::int AS c FROM chain_webhook_events WHERE chain = $1 AND tx_hash = $2',
    ['ethereum', HASH.toLowerCase()],
  );
  check('exactly one chain transaction was claimed', claims.rows[0].c === 1, claims.rows[0]);

  console.log('\nsequential replay');
  const replay = await deliver(body);
  check('a later replay is still accepted', replay.statusCode === 204, replay.body);
  check('the replay does not credit again', (await balanceNow()) === 12.5, {
    balance: await balanceNow(),
  });
  check('the replay adds no transaction row', (await txCount(HASH)) === 1);

  console.log('\ndistinct transaction');
  const other = await deliver(bodyFor(OTHER_HASH, '1'));
  check('a different hash is accepted', other.statusCode === 204, other.body);
  check('a different hash is credited', (await balanceNow()) === 13.5, {
    balance: await balanceNow(),
  });
  check('a different hash gets its own transaction row', (await txCount(OTHER_HASH)) === 1);
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
  await closePools?.().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length)
    console.log(`failures:\n${failures.map((name) => `  - ${name}`).join('\n')}`);
  process.exit(failures.length ? 1 : 0);
}
