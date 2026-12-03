/**
 * Phase 3 checks: the media migration applies cleanly, RLS guards the media
 * table, and media endpoints answer 503 while Telegram storage is unconfigured.
 * Boots its own embedded Postgres, like the Phase 1 and 2 suites.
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
  console.log(`  FAIL ${name}${detail ? ` -> ${JSON.stringify(detail)}` : ''}`);
}

function checkStatus(name, response, expected) {
  check(name, response.statusCode === expected, {
    expected,
    got: response.statusCode,
    body: response.body.slice(0, 300),
  });
  return response;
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

// Drop Fastify's JSON request logs so the checks stay readable.
const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  if (text.startsWith('{"level":')) return true;
  return stdoutWrite(chunk, ...rest);
};

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pg3-'));
const port = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: false,
});

let app;
let withUser;
let closePools;

try {
  console.log('> starting embedded Postgres');
  await db.initialise();
  await db.start();
  await db.createDatabase('lynk');

  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${port}/lynk`;
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: ownerUrl,
    APP_DATABASE_URL: `postgres://lynk_app:lynk_app_test@127.0.0.1:${port}/lynk`,
    JWT_SECRET: 'phase3_test_secret_0123456789_0123456789',
    BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*',
    PUBLIC_APP_URL: 'http://localhost:3000',
    ACCESS_TOKEN_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
  });
  delete process.env.SMTP_HOST;
  // Telegram deliberately left unset: the media endpoints must degrade to 503.
  delete process.env.TELEGRAM_API_ID;
  delete process.env.TELEGRAM_API_HASH;
  delete process.env.TELEGRAM_SESSION;
  delete process.env.TELEGRAM_CHANNEL;

  console.log('> applying migrations');
  await execFileAsync(process.execPath, [join(root, 'dist/shared/db/migrate.js')], {
    cwd: root,
    env: process.env,
  });

  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_test'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');
  await admin.end();

  console.log('\nmigration');
  const schema = new pg.Client({ connectionString: ownerUrl });
  await schema.connect();

  const table = await schema.query("SELECT to_regclass('public.media') AS name");
  check('media table exists', table.rows[0]?.name === 'media');

  const columns = await schema.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'media'`,
  );
  const names = columns.rows.map((row) => row.column_name);
  for (const column of [
    'id',
    'uploader_id',
    'telegram_message_id',
    'file_name',
    'mime_type',
    'size_bytes',
    'kind',
    'created_at',
  ]) {
    check(`media has a ${column} column`, names.includes(column));
  }

  const messageMedia = await schema.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'messages' AND column_name = 'media_id'`,
  );
  check('messages has a media_id column', messageMedia.rowCount === 1);

  const policies = await schema.query(
    `SELECT policyname FROM pg_policies WHERE tablename = 'media'`,
  );
  const policyNames = policies.rows.map((row) => row.policyname);
  check('media has an owner policy', policyNames.includes('media_own'));
  check('media has a participant read policy', policyNames.includes('media_select_participant'));

  const rls = await schema.query(
    `SELECT relrowsecurity FROM pg_class WHERE relname = 'media'`,
  );
  check('RLS is enabled on media', rls.rows[0]?.relrowsecurity === true);
  await schema.end();

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  withUser = poolModule.withUser;
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  await app.ready();

  const call = (method, url, { token, payload } = {}) => {
    const options = { method, url };
    if (payload !== undefined) options.payload = payload;
    if (token) options.headers = { authorization: `Bearer ${token}` };
    return app.inject(options);
  };

  console.log('\nauth setup');
  const register = async (name, email) => {
    const response = await call('POST', '/api/v1/auth/register', {
      payload: { name, email, password: 'Password123!', deviceInfo: 'web' },
    });
    checkStatus(`register ${name} returns 201`, response, 201);
    return response.json();
  };

  const stamp = Date.now();
  const userA = await register('Ava Stone', `ava.${stamp}@example.com`);
  const tokenA = userA.tokens.accessToken;
  const userB = await register('Ben Cole', `ben.${stamp}@example.com`);

  checkStatus(
    'profile setup returns 200',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenA,
      payload: { username: 'ava.stone', name: 'Ava Stone', dateOfBirth: '2001-04-12' },
    }),
    200,
  );

  console.log('\nunconfigured storage');
  const upload = checkStatus(
    'POST /media/upload returns 503',
    await call('POST', '/api/v1/media/upload', { token: tokenA }),
    503,
  );
  check(
    'upload reports TELEGRAM_NOT_CONFIGURED',
    upload.json().error?.code === 'TELEGRAM_NOT_CONFIGURED',
    upload.json(),
  );

  const missing = '00000000-0000-4000-8000-000000000000';
  const download = checkStatus(
    'GET /media/:id returns 503',
    await call('GET', `/api/v1/media/${missing}`, { token: tokenA }),
    503,
  );
  check(
    'download reports TELEGRAM_NOT_CONFIGURED',
    download.json().error?.code === 'TELEGRAM_NOT_CONFIGURED',
    download.json(),
  );

  checkStatus(
    'DELETE /media/:id returns 503',
    await call('DELETE', `/api/v1/media/${missing}`, { token: tokenA }),
    503,
  );

  checkStatus(
    'media requires authentication',
    await call('POST', '/api/v1/media/upload'),
    401,
  );

  console.log('\nrow level security');
  const leaked = await withUser(userB.user.id, (client) =>
    client.query('SELECT id FROM media'),
  );
  check('media rows are invisible to another user', leaked.rows.length === 0);

  let spoofBlocked = false;
  try {
    await withUser(userB.user.id, (client) =>
      client.query(
        `INSERT INTO media (uploader_id, telegram_message_id, file_name, mime_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5)`,
        [userA.user.id, '1', 'a.png', 'image/png', 10],
      ),
    );
  } catch {
    spoofBlocked = true;
  }
  check('RLS blocks a spoofed uploader_id', spoofBlocked);

  const own = await withUser(userA.user.id, (client) =>
    client.query(
      `INSERT INTO media (uploader_id, telegram_message_id, file_name, mime_type, size_bytes)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [userA.user.id, '2', 'a.png', 'image/png', 10],
    ),
  );
  check('a user can insert their own media row', own.rowCount === 1);
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
  await closePools?.().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log(`failures:\n${failures.map((name) => `  - ${name}`).join('\n')}`);
  }
  process.exit(failures.length ? 1 : 0);
}
