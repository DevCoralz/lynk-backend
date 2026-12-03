/**
 * Live API media test: real upload/download through Telegram storage, plus
 * authorisation checks (no cross-user reads or deletes, no spoofed uploader,
 * no token swaps, no self-promotion to admin).
 *
 * Needs TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_SESSION and
 * TELEGRAM_CHANNEL(_ID). Skips itself when storage is not configured.
 *
 *   npm run build && node test/telegram-api.test.mjs
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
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

if (!process.env.TELEGRAM_SESSION || !process.env.TELEGRAM_API_ID) {
  console.log('SKIP: Telegram storage is not configured');
  process.exit(0);
}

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

function checkStatus(name, response, expected) {
  check(name, response.statusCode === expected, {
    expected,
    got: response.statusCode,
    body: response.body.slice(0, 300),
  });
  return response;
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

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

// Multipart body with one file plus optional plain fields.
function multipart(file, fields = {}) {
  const boundary = `----lynk${randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`,
    ),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return { boundary, body: Buffer.concat(chunks) };
}

const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  // Keep warnings and errors; drop only info request logs.
  if (text.startsWith('{"level":30')) return true;
  return stdoutWrite(chunk, ...rest);
};

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pgapi-'));
const port = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: false,
});

let app;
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
    JWT_SECRET: 'telegram_api_test_secret_0123456789_x',
    BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*',
    PUBLIC_APP_URL: 'http://localhost:3000',
    ACCESS_TOKEN_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
  });

  console.log('> applying migrations');
  await execFileAsync(process.execPath, [join(root, 'dist/shared/db/migrate.js')], {
    cwd: root,
    env: process.env,
  });

  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_test'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  await app.ready();

  const call = (method, url, { token, payload, headers = {} } = {}) => {
    const options = { method, url, headers: { ...headers } };
    if (payload !== undefined) options.payload = payload;
    if (token) options.headers.authorization = `Bearer ${token}`;
    return app.inject(options);
  };

  console.log('\nusers');
  const register = async (name, email, extra = {}) => {
    const response = await call('POST', '/api/v1/auth/register', {
      payload: { name, email, password: 'Password123!', deviceInfo: 'web', ...extra },
    });
    checkStatus(`register ${name} returns 201`, response, 201);
    return response.json();
  };

  const stamp = Date.now();
  const userA = await register('Ava Stone', `ava.${stamp}@example.com`);
  const userB = await register('Ben Cole', `ben.${stamp}@example.com`);

  const tokenA = userA.tokens.accessToken;
  const tokenB = userB.tokens.accessToken;

  for (const [token, username] of [
    [tokenA, 'ava.stone'],
    [tokenB, 'ben.cole'],
  ]) {
    checkStatus(
      `setup ${username}`,
      await call('PATCH', '/api/v1/users/me/setup', {
        token,
        payload: { username, name: username, dateOfBirth: '2001-04-12' },
      }),
      200,
    );
  }

  console.log('\nmedia upload');
  const bytes = randomBytes(5 * 1024);
  const upload = multipart({ data: bytes, name: 'photo.png', mime: 'image/png' });
  const uploaded = checkStatus(
    'A uploads a PNG',
    await call('POST', '/api/v1/media/upload', {
      token: tokenA,
      payload: upload.body,
      headers: { 'content-type': `multipart/form-data; boundary=${upload.boundary}` },
    }),
    201,
  );
  const media = uploaded.json().media;
  check('upload returns a media id', typeof media?.media_id === 'string');
  check('upload records the size', media?.size_bytes === bytes.length, media);
  check('upload records the kind', media?.kind === 'image', media);
  check('upload records the mime type', media?.mime_type === 'image/png', media);

  console.log('\nmedia download');
  const download = checkStatus(
    'A downloads their media',
    await call('GET', `/api/v1/media/${media.media_id}`, { token: tokenA }),
    200,
  );
  check('download bytes match the upload', sha(download.rawPayload) === sha(bytes));
  check(
    'download keeps the mime type',
    download.headers['content-type'] === 'image/png',
    download.headers['content-type'],
  );

  console.log('\nauthorisation');
  checkStatus(
    'download without a token is rejected',
    await call('GET', `/api/v1/media/${media.media_id}`),
    401,
  );
  checkStatus(
    'upload without a token is rejected',
    await call('POST', '/api/v1/media/upload', {
      payload: upload.body,
      headers: { 'content-type': `multipart/form-data; boundary=${upload.boundary}` },
    }),
    401,
  );
  checkStatus(
    'a refresh token is not an access token',
    await call('GET', `/api/v1/media/${media.media_id}`, { token: userA.tokens.refreshToken }),
    401,
  );
  const tampered = `${tokenA.slice(0, -2)}xx`;
  checkStatus(
    'a tampered access token is rejected',
    await call('GET', `/api/v1/media/${media.media_id}`, { token: tampered }),
    401,
  );

  checkStatus(
    "B cannot download A's media",
    await call('GET', `/api/v1/media/${media.media_id}`, { token: tokenB }),
    404,
  );
  checkStatus(
    "B cannot delete A's media",
    await call('DELETE', `/api/v1/media/${media.media_id}`, { token: tokenB }),
    404,
  );
  checkStatus(
    "A's media still exists after B's attempt",
    await call('GET', `/api/v1/media/${media.media_id}`, { token: tokenA }),
    200,
  );

  console.log('\nno uploader spoofing');
  const spoof = multipart(
    { data: randomBytes(1024), name: 'b.png', mime: 'image/png' },
    { uploader_id: userA.user.id },
  );
  const spoofed = checkStatus(
    "B uploads while sending uploader_id = A's id",
    await call('POST', '/api/v1/media/upload', {
      token: tokenB,
      payload: spoof.body,
      headers: { 'content-type': `multipart/form-data; boundary=${spoof.boundary}` },
    }),
    201,
  );
  const spoofedId = spoofed.json().media.media_id;
  const owner = await admin.query('SELECT uploader_id FROM media WHERE id = $1', [spoofedId]);
  check(
    'the stored uploader is B, not the spoofed id',
    owner.rows[0]?.uploader_id === userB.user.id,
    owner.rows[0],
  );
  checkStatus(
    "A cannot read B's media just because the body named A",
    await call('GET', `/api/v1/media/${spoofedId}`, { token: tokenA }),
    404,
  );
  checkStatus(
    'B can read their own media',
    await call('GET', `/api/v1/media/${spoofedId}`, { token: tokenB }),
    200,
  );

  console.log('\ndelete');
  checkStatus(
    'A deletes their own media',
    await call('DELETE', `/api/v1/media/${media.media_id}`, { token: tokenA }),
    204,
  );
  checkStatus(
    'deleted media is gone',
    await call('GET', `/api/v1/media/${media.media_id}`, { token: tokenA }),
    404,
  );
  await call('DELETE', `/api/v1/media/${spoofedId}`, { token: tokenB });

  console.log('\nno self-promotion');
  const sneak = await register('Eve Gray', `eve.${stamp}@example.com`, { role: 'admin' });
  checkStatus(
    'setup while sending role = admin succeeds',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: sneak.tokens.accessToken,
      payload: {
        username: 'eve.gray',
        name: 'Eve Gray',
        dateOfBirth: '2000-01-01',
        role: 'admin',
      },
    }),
    200,
  );
  const role = await admin.query('SELECT role FROM users WHERE id = $1', [sneak.user.id]);
  check('the stored role is still user', role.rows[0]?.role === 'user', role.rows[0]);

  const left = await admin.query('SELECT count(*)::int AS n FROM media');
  check('no media rows left behind', left.rows[0]?.n === 0, left.rows[0]);

  await admin.end();
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
  await closePools?.().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) console.log(`failures:\n${failures.map((n) => `  - ${n}`).join('\n')}`);
  process.exit(failures.length ? 1 : 0);
}
