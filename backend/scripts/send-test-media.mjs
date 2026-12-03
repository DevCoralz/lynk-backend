/**
 * Send one file through the real media upload API and leave it in the
 * Telegram channel so it can be checked by eye.
 *
 *   npm run build && node scripts/send-test-media.mjs <file>
 *
 * Boots a throwaway database, registers one user, uploads, then confirms the
 * channel message and prints its id. Nothing is deleted.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);

const filePath = process.argv[2];
if (!filePath) {
  console.error('Usage: node scripts/send-test-media.mjs <file>');
  process.exit(1);
}

if (!process.env.TELEGRAM_SESSION) {
  console.error('Telegram storage is not configured.');
  process.exit(1);
}

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
};

const data = await readFile(filePath);
const fileName = basename(filePath);
const mime = MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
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

const boundary = `----lynk${randomBytes(8).toString('hex')}`;
const body = Buffer.concat([
  Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mime}\r\n\r\n`,
  ),
  data,
  Buffer.from(`\r\n--${boundary}--\r\n`),
]);

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-send-'));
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
  await db.initialise();
  await db.start();
  await db.createDatabase('lynk');

  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${port}/lynk`;
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: ownerUrl,
    APP_DATABASE_URL: `postgres://lynk_app:lynk_app_test@127.0.0.1:${port}/lynk`,
    JWT_SECRET: 'send_test_media_secret_0123456789_x',
  });

  await execFileAsync(process.execPath, [join(root, 'dist/db/migrate.js')], {
    cwd: root,
    env: process.env,
  });

  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_test'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');

  const { buildApp } = await import('../dist/app.js');
  const { closePools: close } = await import('../dist/db/pool.js');
  closePools = close;
  app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  await app.ready();

  const email = `send.${Date.now()}@example.com`;
  const registered = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { name: 'Test Sender', email, password: 'Password123!', deviceInfo: 'web' },
  });
  if (registered.statusCode !== 201) throw new Error(registered.body);
  const { tokens, user } = registered.json();

  const setup = await app.inject({
    method: 'PATCH',
    url: '/api/v1/users/me/setup',
    headers: { authorization: `Bearer ${tokens.accessToken}` },
    payload: { username: 'test.sender', name: 'Test Sender', dateOfBirth: '2000-01-01' },
  });
  if (setup.statusCode !== 200) throw new Error(setup.body);

  console.log(`uploading ${fileName} (${data.length} bytes, ${mime})...`);
  const uploaded = await app.inject({
    method: 'POST',
    url: '/api/v1/media/upload',
    headers: {
      authorization: `Bearer ${tokens.accessToken}`,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  if (uploaded.statusCode !== 201) throw new Error(uploaded.body);
  const { media } = uploaded.json();

  const download = await app.inject({
    method: 'GET',
    url: `/api/v1/media/${media.media_id}`,
    headers: { authorization: `Bearer ${tokens.accessToken}` },
  });
  if (download.statusCode !== 200) throw new Error(download.body);

  const row = await admin.query('SELECT telegram_message_id FROM media WHERE id = $1', [
    media.media_id,
  ]);
  const telegramMessageId = row.rows[0].telegram_message_id;

  console.log('');
  console.log(`uploader       ${user.id}`);
  console.log(`media id       ${media.media_id}`);
  console.log(`telegram id    ${telegramMessageId}`);
  console.log(`channel         ${process.env.TELEGRAM_CHANNEL ?? process.env.TELEGRAM_CHANNEL_ID}`);
  console.log(`byte check      ${sha(download.rawPayload) === sha(data) ? 'ok' : 'MISMATCH'}`);
  console.log('');
  console.log('Open the channel now: the file is the latest post.');

  await admin.end();
} finally {
  await app?.close().catch(() => undefined);
  await closePools?.().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
}
