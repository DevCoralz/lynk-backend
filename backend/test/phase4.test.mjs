/**
 * Phase 4 end-to-end checks: status audience filtering, channel privacy,
 * group membership/roles, and per-user/per-chat/per-channel settings.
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
  if (condition) { passed += 1; console.log(`  ok   ${name}`); return; }
  failures.push(name);
  console.log(`  FAIL ${name}${detail ? ` -> ${JSON.stringify(detail)}` : ''}`);
}

function checkStatus(name, response, expected) {
  check(name, response.statusCode === expected, { expected, got: response.statusCode, body: response.body?.slice?.(0, 200) });
  return response;
}

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pg4-'));
const port = await (async () => {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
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

let app; let serverUrl; let closePools;
try {
  console.log('> starting embedded Postgres');
  const db = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: false });
  await db.initialise(); await db.start(); await db.createDatabase('lynk');
  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${port}/lynk`;
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: ownerUrl,
    APP_DATABASE_URL: `postgres://lynk_app:lynk_app_test@127.0.0.1:${port}/lynk`,
    JWT_SECRET: 'phase4_test_secret_0123456789_0123456789', BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*', PUBLIC_APP_URL: 'http://localhost:3000',
    ACCESS_TOKEN_TTL: '15m', REFRESH_TOKEN_TTL_DAYS: '7',
  });
  delete process.env.SMTP_HOST;
  console.log('> applying migrations');
  await execFileAsync(process.execPath, [join(root, 'dist/shared/db/migrate.js')], { cwd: root, env: process.env });
  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_test'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');
  await admin.end();

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  serverUrl = `http://127.0.0.1:${app.server.address().port}`;

  const call = (method, url, { token, payload } = {}) => {
    const options = { method, url };
    if (payload !== undefined) options.payload = payload;
    if (token) options.headers = { authorization: `Bearer ${token}` };
    return app.inject(options);
  };
  const register = async (name, email) => {
    const r = await call('POST', '/api/v1/auth/register', { payload: { name, email, password: 'Password123!', deviceInfo: 'web' } });
    checkStatus(`register ${name}`, r, 201);
    return r.json();
  };
  const setup = async (token, username) => {
    const r = await call('PATCH', '/api/v1/users/me/setup', { token, payload: { username, name: username, dateOfBirth: '1990-01-01' } });
    checkStatus(`setup ${username}`, r, 200);
  };

  const stamp = Date.now();
  const uA = await register('Ava', `a.${stamp}@example.com`);
  const uB = await register('Ben', `b.${stamp}@example.com`);
  const uC = await register('Cara', `c.${stamp}@example.com`);
  const tA = uA.tokens.accessToken; const tB = uB.tokens.accessToken; const tC = uC.tokens.accessToken;
  await setup(tA, `ava${stamp}`); await setup(tB, `ben${stamp}`); await setup(tC, `cara${stamp}`);

  // ---- status audience filtering
  console.log('\nstatus');
  const stSelected = await call('POST', '/api/v1/status', { token: tA, payload: { type: 'text', text: 'selected only', audience: 'selected', audience_ids: [uB.user.id] } });
  checkStatus('create selected status', stSelected, 201);
  const sid = stSelected.json().status.id;

  const listB = await call('GET', '/api/v1/status', { token: tB });
  check('B sees selected status', listB.json().statuses?.some(s => s.id === sid));
  const listC = await call('GET', '/api/v1/status', { token: tC });
  check('C does not see selected status', !listC.json().statuses?.some(s => s.id === sid));

  const viewC = await call('POST', `/api/v1/status/${sid}/view`, { token: tC });
  checkStatus('C view denied', viewC, 403);
  const reactC = await call('POST', `/api/v1/status/${sid}/react`, { token: tC, payload: { emoji: '👍' } });
  checkStatus('C react denied', reactC, 403);
  const getC = await call('GET', `/api/v1/status/${sid}`, { token: tC });
  checkStatus('C get denied', getC, 403);

  const stExcept = await call('POST', '/api/v1/status', { token: tA, payload: { type: 'text', text: 'except C', audience: 'contacts_except', audience_ids: [uC.user.id] } });
  checkStatus('create except status', stExcept, 201);
  const sid2 = stExcept.json().status.id;
  const listB2 = await call('GET', '/api/v1/status', { token: tB });
  check('B sees except status', listB2.json().statuses?.some(s => s.id === sid2));
  const listC2 = await call('GET', '/api/v1/status', { token: tC });
  check('C does not see except status', !listC2.json().statuses?.some(s => s.id === sid2));

  // ---- channels privacy
  console.log('\nchannels');
  const ch = await call('POST', '/api/v1/channels', { token: tA, payload: { name: 'PrivateCh', is_public: false } });
  checkStatus('create private channel', ch, 201);
  const cid = ch.json().channel.id;
  const getChC = await call('GET', `/api/v1/channels/${cid}`, { token: tC });
  checkStatus('non-follower cannot read private channel', getChC, 403);
  const postsC = await call('GET', `/api/v1/channels/${cid}/posts`, { token: tC });
  checkStatus('non-follower cannot read posts', postsC, 403);

  // A follows? owner already follower. B follow public? channel private; B cannot follow
  const followB = await call('POST', `/api/v1/channels/${cid}/follow`, { token: tB });
  checkStatus('non-owner cannot follow private channel', followB, 403);

  // make public channel
  const ch2 = await call('POST', '/api/v1/channels', { token: tA, payload: { name: 'PublicCh', is_public: true } });
  checkStatus('create public channel', ch2, 201);
  const cid2 = ch2.json().channel.id;
  const post = await call('POST', `/api/v1/channels/${cid2}/posts`, { token: tA, payload: { text: 'hello' } });
  checkStatus('owner posts', post, 201);
  const pid = post.json().post.id;
  const reactC2 = await call('POST', `/api/v1/channels/posts/${pid}/react`, { token: tC, payload: { emoji: '❤️' } });
  checkStatus('follower-less user can react to public post', reactC2, 204);

  // channel settings access
  const chSetC = await call('GET', `/api/v1/channels/${cid}/settings`, { token: tC });
  checkStatus('non-follower cannot read private channel settings', chSetC, 403);

  // ---- groups
  console.log('\ngroups');
  const grp = await call('POST', '/api/v1/groups', { token: tA, payload: { name: 'G', member_ids: [uB.user.id] } });
  checkStatus('create group', grp, 201);
  const gcid = grp.json().conversation_id;
  const getGC = await call('GET', `/api/v1/groups/${gcid}`, { token: tC });
  checkStatus('non-member cannot read group', getGC, 403);
  const getGB = await call('GET', `/api/v1/groups/${gcid}`, { token: tB });
  checkStatus('member can read group', getGB, 200);
  // admin-only patch by member
  const patchGB = await call('PATCH', `/api/v1/groups/${gcid}`, { token: tB, payload: { name: 'X' } });
  checkStatus('non-admin cannot patch group', patchGB, 403);
  // owner role change protection
  const roleChange = await call('PATCH', `/api/v1/groups/${gcid}/members/${uA.user.id}`, { token: tA, payload: { role: 'admin' } });
  checkStatus('cannot change owner role', roleChange, 403);

  // ---- settings
  console.log('\nsettings');
  const conv = await call('POST', '/api/v1/conversations', { token: tA, payload: { other_user_id: uB.user.id } });
  checkStatus('create conv', conv, 201);
  const convId = conv.json().conversation.conversation_id;
  const chatSetC = await call('GET', `/api/v1/chats/${convId}/settings`, { token: tC });
  checkStatus('non-participant cannot read chat settings', chatSetC, 403);
  const chatSetA = await call('GET', `/api/v1/chats/${convId}/settings`, { token: tA });
  checkStatus('participant can read chat settings', chatSetA, 200);

  // user settings own
  const us = await call('GET', '/api/v1/settings', { token: tA });
  checkStatus('get user settings', us, 200);
  const usp = await call('PATCH', '/api/v1/settings', { token: tA, payload: { read_receipts: false } });
  checkStatus('patch user settings', usp, 200);

  console.log(`\n${passed} passed, ${failures.length} failed`);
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
