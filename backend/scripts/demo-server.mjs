/**
 * Local demo stack for the web client: a throw-away Postgres, the migrations,
 * two seeded accounts and the real API on port 3000.
 *
 *   npm run build && node scripts/demo-server.mjs
 *
 * Logins: ava@lynk.app / ben@lynk.app, password Password123!
 * No email is sent, so verification codes for new signups appear in this log.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);

const AVA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';
const THREAD = '33333333-3333-4333-8333-333333333333';
const BOT = '44444444-4444-4444-8444-444444444444';
const BOT_THREAD = '55555555-5555-4555-8555-555555555555';
const BOT_TOKEN = `${BOT}:0123456789abcdef0123456789abcdef0123456789abcdef`;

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

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-demo-'));
const dbPort = await freePort();
// The preview shows port 3000, so the client keeps it and the API steps aside.
const apiPort = Number(process.env.LYNK_DEMO_API_PORT ?? 3001);
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port: dbPort,
  persistent: false,
});

let app;
let admin;

try {
  console.log('> starting embedded Postgres');
  await db.initialise();
  await db.start();
  await db.createDatabase('lynk');

  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${dbPort}/lynk`;
  Object.assign(process.env, {
    NODE_ENV: 'development',
    PORT: String(apiPort),
    HOST: '0.0.0.0',
    DATABASE_URL: ownerUrl,
    APP_DATABASE_URL: `postgres://lynk_app:lynk_app_demo@127.0.0.1:${dbPort}/lynk`,
    JWT_SECRET: 'lynk_demo_secret_0123456789abcdef0123456789',
    // Set CORS_ORIGINS when a browser on another origin (a deployed preview)
    // needs to talk to this throw-away stack.
    CORS_ORIGINS: process.env.CORS_ORIGINS ?? '*',
    PUBLIC_APP_URL: process.env.PUBLIC_APP_URL ?? 'http://localhost:5173',
    BCRYPT_ROUNDS: '10',
  });

  console.log('> applying migrations');
  await execFileAsync(process.execPath, [join(root, 'dist/shared/db/migrate.js')], {
    cwd: root,
    env: process.env,
  });

  admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_demo'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');

  console.log('> seeding demo accounts');
  const passwordHash = bcrypt.hashSync('Password123!', 10);
  await admin.query(
    `INSERT INTO users
       (id, name, email, password_hash, email_verified, username, date_of_birth, bio,
        profile_setup_completed, last_seen_at)
     VALUES
       ($1, 'Ava Stone', 'ava@lynk.app', $3, true, 'ava.stone', '1999-04-12',
        'Building Lynk. Coffee first.', true, now()),
       ($2, 'Ben Cole', 'ben@lynk.app', $3, true, 'ben.cole', '1998-09-03',
        'Product and pixels.', true, now())
     ON CONFLICT DO NOTHING`,
    [AVA, BEN, passwordHash],
  );

  await admin.query(
    `INSERT INTO conversations (id, type, created_by, last_message_at)
     VALUES ($1, 'direct', $2, now())
     ON CONFLICT DO NOTHING`,
    [THREAD, BEN],
  );
  await admin.query(
    `INSERT INTO conversation_participants (conversation_id, user_id, last_read_at)
     VALUES ($1, $2, now()), ($1, $3, now())
     ON CONFLICT DO NOTHING`,
    [THREAD, AVA, BEN],
  );

  const existing = await admin.query(
    'SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1',
    [THREAD],
  );
  if (existing.rows[0].n === 0) {
    const thread = [
      [BEN, 'Hey! The web client is up 🚀', 46],
      [AVA, 'Just opened it. Looks like Telegram 👀', 40],
      [BEN, 'Send me a screenshot when you have one', 33],
      [AVA, 'Attach a file with the paperclip and it lands here.', 27],
    ];
    for (const [sender, text, minutesAgo] of thread) {
      await admin.query(
        `INSERT INTO messages (id, conversation_id, sender_id, text, created_at)
         VALUES ($1, $2, $3, $4, now() - ($5::text || ' minutes')::interval)`,
        [crypto.randomUUID(), THREAD, sender, text, String(minutesAgo)],
      );
    }
    await admin.query(
      "UPDATE conversations SET last_message_at = now() - interval '27 minutes' WHERE id = $1",
      [THREAD],
    );
  }

  console.log('> seeding the demo bot');
  await admin.query(
    `INSERT INTO users
       (id, name, email, password_hash, email_verified, username, bio,
        profile_setup_completed, is_bot, last_seen_at)
     VALUES ($1, 'Lynk Helper', $2, $3, true, 'lynk_helper_bot',
             'Answers questions and shows buttons.', true, true, now())
     ON CONFLICT DO NOTHING`,
    [BOT, `bot-${BOT}@bots.lynk.local`, passwordHash],
  );
  await admin.query(
    `INSERT INTO bots (id, user_id, owner_id, username, name, description, token_hash)
     VALUES ($1, $1, $2, 'lynk_helper_bot', 'Lynk Helper',
             'Answers questions and shows buttons.', $3)
     ON CONFLICT DO NOTHING`,
    [BOT, AVA, createHash('sha256').update(BOT_TOKEN).digest('hex')],
  );
  await admin.query(
    `INSERT INTO conversations (id, type, created_by, last_message_at)
     VALUES ($1, 'direct', $2, now())
     ON CONFLICT DO NOTHING`,
    [BOT_THREAD, AVA],
  );
  await admin.query(
    `INSERT INTO conversation_participants (conversation_id, user_id, last_read_at)
     VALUES ($1, $2, now()), ($1, $3, now())
     ON CONFLICT DO NOTHING`,
    [BOT_THREAD, AVA, BOT],
  );

  const botMessages = await admin.query(
    'SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1',
    [BOT_THREAD],
  );
  if (botMessages.rows[0].n === 0) {
    await admin.query(
      `INSERT INTO messages (id, conversation_id, sender_id, text, created_at)
       VALUES ($1, $2, $3, 'Hi! What can you do?', now() - interval '20 minutes')`,
      [crypto.randomUUID(), BOT_THREAD, AVA],
    );
    await admin.query(
      `INSERT INTO messages (id, conversation_id, sender_id, text, reply_markup, created_at)
       VALUES ($1, $2, $3, 'I can send inline buttons. Try one 👇', $4,
               now() - interval '18 minutes')`,
      [
        crypto.randomUUID(),
        BOT_THREAD,
        BOT,
        JSON.stringify({
          inline_keyboard: [
            [{ text: "What's new", callback_data: 'news' }],
            [{ text: 'Open the docs', url: 'https://example.com' }],
          ],
        }),
      ],
    );
    await admin.query(
      "UPDATE conversations SET last_message_at = now() - interval '18 minutes' WHERE id = $1",
      [BOT_THREAD],
    );
  }

  console.log(`> starting the API on http://0.0.0.0:${apiPort}`);
  const { buildApp } = await import('../dist/app.js');
  const { attachRealtime } = await import('../dist/shared/realtime/socket.js');
  app = await buildApp();
  // Socket.IO shares the HTTP server, exactly like src/server.ts.
  attachRealtime(app);
  await app.listen({ port: apiPort, host: '0.0.0.0' });

  console.log('');
  console.log('  demo accounts');
  console.log('    ava@lynk.app / Password123!');
  console.log('    ben@lynk.app / Password123!');
  console.log('  demo bot token (Bot API)');
  console.log(`    ${BOT_TOKEN}`);
  console.log('  verification codes for new signups are printed below');
  console.log('');

  const shutdown = async () => {
    await app?.close().catch(() => undefined);
    await admin?.end().catch(() => undefined);
    await db.stop().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
} catch (error) {
  console.error(error);
  await app?.close().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await db.stop().catch(() => undefined);
  process.exit(1);
}
