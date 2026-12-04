/**
 * Bot platform test: bot creation, Bot API auth, updates, sending, inline
 * keyboards, callback queries, edits, commands, webhook delivery, token
 * rotation, ownership and cleanup.
 *
 * Boots its own throw-away Postgres, so no external services are needed.
 *
 *   npm run build && node test/bots.test.mjs
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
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

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

// Silence info request logs; warnings, errors and mailer output stay visible.
const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  if (text.startsWith('{"level":30')) return true;
  return stdoutWrite(chunk, ...rest);
};

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pgbots-'));
const dbPort = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port: dbPort,
  persistent: false,
});

let app;
let closePools;
let admin;
let hookServer;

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
    JWT_SECRET: 'bots_test_secret_0123456789abcdef012345',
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

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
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

  console.log('\naccounts');
  const register = async (name, email) => {
    const response = await call('POST', '/api/v1/auth/register', {
      payload: { name, email, password: 'Password123!', deviceInfo: 'web' },
    });
    checkStatus(`register ${name} returns 201`, response, 201);
    return response.json();
  };

  const stamp = Date.now();
  const userA = await register('Ava Stone', `bots.ava.${stamp}@example.com`);
  const userB = await register('Ben Cole', `bots.ben.${stamp}@example.com`);

  const setup = async (token, username) =>
    checkStatus(
      `setup ${username}`,
      await call('PATCH', '/api/v1/users/me/setup', {
        token,
        payload: { username, name: username, dateOfBirth: '2000-01-01' },
      }),
      200,
    );

  await setup(userA.tokens.accessToken, 'bots.ava');
  await setup(userB.tokens.accessToken, 'bots.ben');

  console.log('\nlogin after setup');
  const relogin = checkStatus(
    'login returns 200 for a completed profile',
    await call('POST', '/api/v1/auth/login', {
      payload: { email: `bots.ava.${stamp}@example.com`, password: 'Password123!' },
    }),
    200,
  ).json().user;
  check('login returns the stored username', relogin.username === 'bots.ava');
  check('login returns the stored date of birth', relogin.dateOfBirth === '2000-01-01');
  check('login reports completed profile setup', relogin.profileSetupCompleted === true);

  const tokenA = userA.tokens.accessToken;
  const tokenB = userB.tokens.accessToken;

  console.log('\nbot creation');
  checkStatus(
    'a username without "bot" is rejected',
    await call('POST', '/api/v1/bots', {
      token: tokenA,
      payload: { username: 'helper', name: 'Helper' },
    }),
    400,
  );

  const created = checkStatus(
    'A creates a bot',
    await call('POST', '/api/v1/bots', {
      token: tokenA,
      payload: { username: 'feedback_bot', name: 'Feedback Bot', description: 'Collects feedback' },
    }),
    201,
  ).json();
  const bot = created.bot;
  let botToken = created.token;

  check('the bot has a username', bot.username === 'feedback_bot', bot);
  check('the bot is marked as a bot', bot.isBot === true, bot);
  check('a token is returned once', typeof botToken === 'string' && botToken.includes(':'));

  const stored = await admin.query('SELECT token_hash FROM bots WHERE id = $1', [bot.id]);
  check('only the token hash is stored', stored.rows[0]?.token_hash !== botToken);

  const found = await call('GET', '/api/v1/users/search?q=feedback_bot', { token: tokenA });
  checkStatus('the bot is discoverable', found, 200);
  check(
    'discovery marks the bot',
    found.json().results.some((result) => result.id === bot.id && result.isBot === true),
    found.json(),
  );

  checkStatus(
    'a duplicate bot username is rejected',
    await call('POST', '/api/v1/bots', {
      token: tokenB,
      payload: { username: 'feedback_bot', name: 'Copy' },
    }),
    409,
  );

  console.log('\nbot api auth');
  const botCall = (method, payload) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/bot/${botToken}/${method}`,
      headers: { 'content-type': 'application/json' },
      payload: payload ?? {},
    });
  const botOk = async (name, method, payload) => {
    const response = await botCall(method, payload);
    checkStatus(name, response, 200);
    const body = response.json();
    check(`${name} reports ok`, body.ok === true, body);
    return body.result;
  };

  const me = await botOk('getMe answers', 'getMe');
  check('getMe returns the handle', me.username === 'feedback_bot', me);

  const badToken = await app.inject({
    method: 'POST',
    url: '/api/v1/bot/00000000-0000-4000-8000-000000000000:deadbeef/getMe',
    payload: {},
  });
  checkStatus('an unknown token is rejected', badToken, 401);
  check('the error is in the Bot API envelope', badToken.json().ok === false, badToken.json());

  checkStatus(
    'B cannot read the bot',
    await call('GET', `/api/v1/bots/${bot.id}`, { token: tokenB }),
    404,
  );

  console.log('\nupdates');
  const conversation = checkStatus(
    'A starts a chat with the bot',
    await call('POST', '/api/v1/conversations', {
      token: tokenA,
      payload: { other_user_id: bot.userId },
    }),
    201,
  ).json().conversation.conversation_id;

  checkStatus(
    'A sends a message to the bot',
    await call('POST', `/api/v1/conversations/${conversation}/messages`, {
      token: tokenA,
      payload: { text: 'hello bot' },
    }),
    201,
  );

  const updates = await botOk('getUpdates returns the message', 'getUpdates', { timeout: 0 });
  const update = Array.isArray(updates)
    ? updates.find((item) => item.message?.text === 'hello bot')
    : null;
  check('the update carries the message', Boolean(update), updates);
  check('the update carries the chat id', update?.message?.chat?.id === conversation, update);
  check('the update carries the sender', update?.message?.from?.id === userA.user.id, update);

  const lastUpdateId = Array.isArray(updates)
    ? Math.max(0, ...updates.map((item) => item.update_id))
    : 0;

  const emptyPoll = await botOk('getUpdates honours the timeout', 'getUpdates', {
    offset: lastUpdateId + 1,
    timeout: 1,
  });
  check('the poll returns no new updates', Array.isArray(emptyPoll) && emptyPoll.length === 0);

  console.log('\nsending');
  const sent = await botOk('the bot replies', 'sendMessage', {
    chat_id: conversation,
    text: 'Hi Ava, how can I help?',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Help', callback_data: 'help' },
          { text: 'Docs', url: 'https://example.com/docs' },
        ],
      ],
    },
  });
  check('the reply has a message id', typeof sent.message_id === 'string', sent);

  const history = await call('GET', `/api/v1/conversations/${conversation}/messages`, {
    token: tokenA,
  });
  const reply = history.json().messages.find((message) => message.message_id === sent.message_id);
  check('the reply lands in the history', Boolean(reply), history.json().messages);
  check('the reply keeps the keyboard', Boolean(reply?.reply_markup?.inline_keyboard), reply);
  check('the reply comes from the bot', reply?.sender_id === bot.userId, reply);
  check('the bot exposes its user id', bot.userId === bot.id);

  const chat = await botOk('getChat finds the conversation', 'getChat', { chat_id: conversation });
  check('getChat names the person', chat.username === 'bots.ava', chat);

  const typing = await botOk('sendChatAction is accepted', 'sendChatAction', {
    chat_id: conversation,
    action: 'typing',
  });
  check('the typing action returns true', typing === true);

  console.log('\ncallbacks');
  const tap = await call('POST', `/api/v1/messages/${sent.message_id}/callback`, {
    token: tokenA,
    payload: { data: 'help' },
  });
  checkStatus('A taps the inline button', tap, 202);
  const callbackId = tap.json().callback_query_id;
  check('the tap returns a callback id', typeof callbackId === 'string');

  checkStatus(
    "B cannot tap A's button",
    await call('POST', `/api/v1/messages/${sent.message_id}/callback`, {
      token: tokenB,
      payload: { data: 'help' },
    }),
    403,
  );

  const callbackUpdates = await botOk('the bot receives the tap', 'getUpdates', {
    offset: lastUpdateId + 1,
  });
  const callback = Array.isArray(callbackUpdates)
    ? callbackUpdates.find((item) => item.callback_query?.id === callbackId)
    : null;
  check('the callback query arrives', Boolean(callback), callbackUpdates);
  check('the callback data arrives', callback?.callback_query?.data === 'help', callback);

  const answered = await botOk('the bot answers the tap', 'answerCallbackQuery', {
    callback_query_id: callbackId,
    text: 'On it',
    show_alert: true,
  });
  check('answering returns true', answered === true);

  console.log('\nediting and deleting');
  await botOk('the bot edits its message', 'editMessageText', {
    chat_id: conversation,
    message_id: sent.message_id,
    text: 'Hi Ava, edited',
  });
  const edited = await call('GET', `/api/v1/conversations/${conversation}/messages`, {
    token: tokenA,
  });
  check(
    'the edit is stored',
    edited.json().messages.find((message) => message.message_id === sent.message_id)?.text ===
      'Hi Ava, edited',
    edited.json().messages,
  );

  await botOk('the bot deletes its message', 'deleteMessage', {
    chat_id: conversation,
    message_id: sent.message_id,
  });
  const afterDelete = await call('GET', `/api/v1/conversations/${conversation}/messages`, {
    token: tokenA,
  });
  check(
    'the delete is stored',
    afterDelete.json().messages.find((message) => message.message_id === sent.message_id)
      ?.deleted === true,
    afterDelete.json().messages,
  );

  console.log('\ncommands');
  const setCommands = await botOk('the bot sets its commands', 'setMyCommands', {
    commands: [{ command: 'help', description: 'Show help' }],
  });
  check('setting commands returns true', setCommands === true);

  const myCommands = await botOk('the bot reads its commands', 'getMyCommands');
  check(
    'the command list comes back',
    Array.isArray(myCommands) && myCommands[0]?.command === 'help',
    myCommands,
  );

  const badCommands = await botCall('setMyCommands', {
    commands: [{ command: 'Help!', description: 'Nope' }],
  });
  checkStatus('an invalid command is rejected', badCommands, 400);
  check('the command error is in the envelope', badCommands.json().ok === false);

  console.log('\nwebhooks');
  const received = [];
  hookServer = createHttpServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      try {
        received.push({ headers: request.headers, body: JSON.parse(body || '{}') });
      } catch {
        received.push({ headers: request.headers, body: null });
      }
      response.statusCode = 200;
      response.end('ok');
    });
  });
  await new Promise((resolve) => hookServer.listen(0, '127.0.0.1', resolve));
  const hookPort = hookServer.address().port;

  checkStatus(
    'the owner clears pending updates',
    await call('POST', `/api/v1/bots/${bot.id}/clear-updates`, { token: tokenA }),
    204,
  );

  const hooked = await botOk('the bot sets a webhook', 'setWebhook', {
    url: `http://127.0.0.1:${hookPort}/hook`,
    secret_token: 'hook-secret',
  });
  check('setting the webhook returns true', hooked === true);

  checkStatus(
    'A sends another message',
    await call('POST', `/api/v1/conversations/${conversation}/messages`, {
      token: tokenA,
      payload: { text: 'webhook hello' },
    }),
    201,
  );

  const delivered = await waitFor(() =>
    received.some((entry) => entry.body?.message?.text === 'webhook hello'),
  );
  check('the webhook receives the update', delivered, received);

  const entry = received.find((item) => item.body?.message?.text === 'webhook hello');
  check(
    'the secret header is present',
    entry?.headers['x-lynk-bot-api-secret-token'] === 'hook-secret',
    entry?.headers,
  );

  const info = await botOk('getWebhookInfo answers', 'getWebhookInfo');
  check('the webhook url is reported', info.url.includes(String(hookPort)), info);
  check('the queue is empty after delivery', info.pending_update_count === 0, info);

  await botOk('the bot removes its webhook', 'deleteWebhook', {});
  const cleared = await botOk('getWebhookInfo after removal', 'getWebhookInfo');
  check('the webhook url is empty', cleared.url === '', cleared);

  console.log('\ntoken rotation');
  const rotated = await call('POST', `/api/v1/bots/${bot.id}/rotate-token`, { token: tokenA });
  checkStatus('A rotates the bot token', rotated, 200);
  const rotatedToken = rotated.json().token;
  check('a new token is returned', typeof rotatedToken === 'string' && rotatedToken !== botToken);

  const oldTokenCall = await app.inject({
    method: 'POST',
    url: `/api/v1/bot/${botToken}/getMe`,
    payload: {},
  });
  checkStatus('the old token stops working', oldTokenCall, 401);

  botToken = rotatedToken;
  const rotatedMe = await app.inject({
    method: 'POST',
    url: `/api/v1/bot/${botToken}/getMe`,
    payload: {},
  });
  checkStatus('the new token works', rotatedMe, 200);

  checkStatus(
    'the bot cannot message a stranger',
    await app.inject({
      method: 'POST',
      url: `/api/v1/bot/${botToken}/sendMessage`,
      headers: { 'content-type': 'application/json' },
      payload: { chat_id: userB.user.id, text: 'hi' },
    }),
    404,
  );

  console.log('\ncleanup');
  const list = await call('GET', '/api/v1/bots', { token: tokenA });
  checkStatus('A lists their bots', list, 200);
  check(
    'the list has the bot',
    list.json().bots.some((item) => item.id === bot.id),
    list.json(),
  );

  checkStatus(
    'B cannot delete the bot',
    await call('DELETE', `/api/v1/bots/${bot.id}`, { token: tokenB }),
    404,
  );

  checkStatus(
    'A deletes the bot',
    await call('DELETE', `/api/v1/bots/${bot.id}`, { token: tokenA }),
    204,
  );

  const deletedToken = await app.inject({
    method: 'POST',
    url: `/api/v1/bot/${botToken}/getMe`,
    payload: {},
  });
  checkStatus('the deleted bot token is rejected', deletedToken, 401);

  const gone = await call('GET', '/api/v1/users/search?q=feedback_bot', { token: tokenA });
  check(
    'the bot is gone from discovery',
    !gone.json().results.some((result) => result.id === bot.id),
    gone.json(),
  );
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
  await closePools?.().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  hookServer?.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length)
    console.log(`failures:\n${failures.map((name) => `  - ${name}`).join('\n')}`);
  process.exit(failures.length ? 1 : 0);
}
