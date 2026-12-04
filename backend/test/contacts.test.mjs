/**
 * Contacts & blocks end-to-end checks.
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
    body: response.body?.slice?.(0, 200),
  });
  return response;
}

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pg5-'));
const port = await (async () => {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
})();

const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  if (text.startsWith('{"level":')) return true;
  return stdoutWrite(chunk, ...rest);
};

let app;
let closePools;
try {
  console.log('> starting embedded Postgres');
  const db = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
  });
  await db.initialise();
  await db.start();
  await db.createDatabase('lynk');
  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${port}/lynk`;
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: ownerUrl,
    APP_DATABASE_URL: `postgres://lynk_app:lynk_app_test@127.0.0.1:${port}/lynk`,
    JWT_SECRET: 'phase5_test_secret_0123456789_0123456789',
    BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*',
    PUBLIC_APP_URL: 'http://localhost:3000',
    ACCESS_TOKEN_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
  });
  delete process.env.SMTP_HOST;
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

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  await app.ready();

  const call = (method, url, { token, payload } = {}) => {
    const options = { method, url };
    if (payload !== undefined) options.payload = payload;
    if (token) options.headers = { authorization: `Bearer ${token}` };
    return app.inject(options);
  };
  const register = async (name, email) => {
    const r = await call('POST', '/api/v1/auth/register', {
      payload: { name, email, password: 'Password123!', deviceInfo: 'web' },
    });
    checkStatus(`register ${name}`, r, 201);
    return r.json();
  };
  const setup = async (token, username) => {
    const r = await call('PATCH', '/api/v1/users/me/setup', {
      token,
      payload: { username, name: username, dateOfBirth: '1990-01-01' },
    });
    checkStatus(`setup ${username}`, r, 200);
  };

  const stamp = Date.now();
  const uA = await register('Ava', `a.${stamp}@example.com`);
  const uB = await register('Ben', `b.${stamp}@example.com`);
  const tA = uA.tokens.accessToken;
  const tB = uB.tokens.accessToken;
  await setup(tA, `ava${stamp}`);
  await setup(tB, `ben${stamp}`);

  // ---- contacts CRUD
  console.log('\\ncontacts');
  const addC = await call('POST', '/api/v1/contacts', {
    token: tA,
    payload: { user_id: uB.user.id },
  });
  checkStatus('add contact', addC, 201);
  const listC = await call('GET', '/api/v1/contacts', { token: tA });
  checkStatus('list contacts', listC, 200);
  check(
    'contact present',
    listC.json().contacts?.some((c) => c.contact_user_id === uB.user.id),
  );
  const delC = await call('DELETE', `/api/v1/contacts/${uB.user.id}`, { token: tA });
  checkStatus('delete contact', delC, 204);

  // ---- blocks
  console.log('\\nblocks');
  const addB = await call('POST', '/api/v1/blocks', {
    token: tA,
    payload: { user_id: uB.user.id },
  });
  checkStatus('block user', addB, 201);
  const listB = await call('GET', '/api/v1/blocks', { token: tA });
  checkStatus('list blocks', listB, 200);
  check(
    'block present',
    listB.json().blocks?.some((b) => b.blocked_id === uB.user.id),
  );

  // search shows blocked user annotated
  const search = await call('GET', `/api/v1/users/search?q=ben${stamp}`, { token: tA });
  checkStatus('search', search, 200);
  const found = search.json().results?.find((r) => r.id === uB.user.id);
  check('blocked user appears in search', !!found);
  check('blocked flag true', found?.blocked === true);

  // conversation creation is allowed while blocked (no block leak)
  const convBlocked = await call('POST', '/api/v1/conversations', {
    token: tA,
    payload: { other_user_id: uB.user.id },
  });
  checkStatus('create conv while blocked succeeds', convBlocked, 201);

  // unblock
  const unblock = await call('DELETE', `/api/v1/blocks/${uB.user.id}`, { token: tA });
  checkStatus('unblock', unblock, 204);

  // silent delivery: create conv first, then block, send while blocked
  console.log('\\nsilent delivery');
  const conv = await call('POST', '/api/v1/conversations', {
    token: tA,
    payload: { other_user_id: uB.user.id },
  });
  checkStatus('create conv', conv, 200);
  const convId = conv.json().conversation.conversation_id;
  // A sends a message to set last_message
  const m1 = await call('POST', `/api/v1/conversations/${convId}/messages`, {
    token: tA,
    payload: { text: 'hello' },
  });
  checkStatus('A sends hello', m1, 201);
  const { rows: lmRowsBefore } = await poolModule.systemPool.query(
    'SELECT last_message_at FROM conversations WHERE id=$1',
    [convId],
  );
  const lmBefore = lmRowsBefore[0].last_message_at;

  // A blocks B
  await call('POST', '/api/v1/blocks', { token: tA, payload: { user_id: uB.user.id } });

  // B sends message while blocked -> stored, appears sent
  const m2 = await call('POST', `/api/v1/conversations/${convId}/messages`, {
    token: tB,
    payload: { text: 'blocked msg' },
  });
  checkStatus('blocked sender message accepted', m2, 201);
  check('message returned to sender', m2.json().message?.text === 'blocked msg');

  // A (blocker) can read whole chat including blocked message
  const msgsA = await call('GET', `/api/v1/conversations/${convId}/messages`, { token: tA });
  checkStatus('A reads messages', msgsA, 200);
  check(
    'blocked message hidden from blocker',
    !msgsA.json().messages?.some((m) => m.text === 'blocked msg'),
  );
  const msgsB = await call('GET', `/api/v1/conversations/${convId}/messages`, { token: tB });
  checkStatus('B reads messages', msgsB, 200);
  check(
    'blocked message visible to sender',
    msgsB.json().messages?.some((m) => m.text === 'blocked msg'),
  );

  // silent: last_message_at must not advance for a blocked sender
  const { rows: lmRowsAfter } = await poolModule.systemPool.query(
    'SELECT last_message_at FROM conversations WHERE id=$1',
    [convId],
  );
  const lmAfter = lmRowsAfter[0].last_message_at;
  check(
    'last_message_at unchanged (silent)',
    new Date(lmAfter).getTime() === new Date(lmBefore).getTime(),
  );

  // privacy: message_permission nobody -> B cannot message even if unblocked
  console.log('\\nprivacy');
  await call('DELETE', `/api/v1/blocks/${uB.user.id}`, { token: tA });
  // set A's message_permission to nobody (A is target for B's messages? message_permission on target A)
  await call('PATCH', '/api/v1/settings', { token: tA, payload: { message_permission: 'nobody' } });
  await new Promise((r) => setTimeout(r, 1100));
  const m3 = await call('POST', `/api/v1/conversations/${convId}/messages`, {
    token: tB,
    payload: { text: 'not allowed' },
  });
  checkStatus('privacy nobody returns 403', m3, 403);
  check('code NOT_ALLOWED', m3.json().error?.code === 'NOT_ALLOWED');

  // contact-gated: set contacts, add B as contact of A, then allowed
  await call('PATCH', '/api/v1/settings', {
    token: tA,
    payload: { message_permission: 'contacts' },
  });
  await call('POST', '/api/v1/contacts', { token: tA, payload: { user_id: uB.user.id } });
  await new Promise((r) => setTimeout(r, 1100));
  const m4 = await call('POST', `/api/v1/conversations/${convId}/messages`, {
    token: tB,
    payload: { text: 'now allowed' },
  });
  checkStatus('contact allowed', m4, 201);

  console.log(`\\n${passed} passed, ${failures.length} failed`);
  await app.close().catch(() => {});
  await closePools?.().catch(() => {});
  await db.stop().catch(() => {});
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(failures.length ? 1 : 0);
} catch (e) {
  console.error(e);
  await app?.close().catch(() => {});
  await closePools?.().catch(() => {});
  process.exit(1);
}
