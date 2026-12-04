/**
 * Phase 2 end-to-end checks: profile setup, discovery, 1-to-1 conversations,
 * messages, pagination, unread counts, RLS and the Socket.IO delivery path.
 * Boots its own embedded Postgres, like the Phase 1 suite. Run with `npm test`.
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
import { io as ioClient } from 'socket.io-client';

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function once(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function emitAck(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout for ${event}`)), timeoutMs);
    socket.emit(event, payload, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pg2-'));
const port = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: false,
});

let app;
let serverUrl;
let withUser;
let closePools;
const sockets = [];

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
    JWT_SECRET: 'phase2_test_secret_0123456789_0123456789',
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
  const socketModule = await import('../dist/shared/realtime/socket.js');
  withUser = poolModule.withUser;
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  socketModule.attachRealtime(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  serverUrl = `http://127.0.0.1:${app.server.address().port}`;
  await app.ready();

  const call = (method, url, { token, payload } = {}) => {
    const options = { method, url };
    if (payload !== undefined) options.payload = payload;
    if (token) options.headers = { authorization: `Bearer ${token}` };
    return app.inject(options);
  };

  const register = async (name, email) => {
    const response = await call('POST', '/api/v1/auth/register', {
      payload: { name, email, password: 'Password123!', deviceInfo: 'web' },
    });
    checkStatus(`register ${name} returns 201`, response, 201);
    return response.json();
  };

  const stamp = Date.now();
  const emailA = `ava.${stamp}@example.com`;
  const emailB = `ben.${stamp}@example.com`;
  const emailC = `cara.${stamp}@example.com`;

  console.log('\nregistration');
  const userA = await register('Ava Stone', emailA);
  const tokenA = userA.tokens.accessToken;
  const userB = await register('Ben Cole', emailB);
  const tokenB = userB.tokens.accessToken;
  const userC = await register('Cara Diaz', emailC);
  const tokenC = userC.tokens.accessToken;

  console.log('\nprofile setup gate');
  const blockedChat = checkStatus(
    'GET /conversations before setup returns 403',
    await call('GET', '/api/v1/conversations', { token: tokenA }),
    403,
  );
  check(
    'the gate uses PROFILE_SETUP_REQUIRED',
    blockedChat.json().error?.code === 'PROFILE_SETUP_REQUIRED',
    blockedChat.json(),
  );
  checkStatus(
    'search before setup returns 403',
    await call('GET', '/api/v1/users/search?q=ben', { token: tokenA }),
    403,
  );
  checkStatus(
    'creating a conversation before setup returns 403',
    await call('POST', '/api/v1/conversations', {
      token: tokenA,
      payload: { other_user_id: userB.user.id },
    }),
    403,
  );
  checkStatus(
    'GET /users/me still works before setup',
    await call('GET', '/api/v1/users/me', { token: tokenA }),
    200,
  );

  console.log('\nusername validation');
  checkStatus(
    'too-short username returns 400',
    await call('POST', '/api/v1/users/me/check-username', {
      token: tokenA,
      payload: { username: 'ab' },
    }),
    400,
  );
  checkStatus(
    'username starting with a dot returns 400',
    await call('POST', '/api/v1/users/me/check-username', {
      token: tokenA,
      payload: { username: '.ava' },
    }),
    400,
  );
  checkStatus(
    'reserved username returns 400',
    await call('POST', '/api/v1/users/me/check-username', {
      token: tokenA,
      payload: { username: 'admin' },
    }),
    400,
  );
  const available = checkStatus(
    'free username reports available',
    await call('POST', '/api/v1/users/me/check-username', {
      token: tokenA,
      payload: { username: 'Ava.Stone' },
    }),
    200,
  );
  check('usernames are normalised to lowercase', available.json().username === 'ava.stone');
  check('free username is available', available.json().available === true);

  console.log('\nprofile setup');
  checkStatus(
    'under-13 date of birth returns 400',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenA,
      payload: { username: 'ava.stone', name: 'Ava Stone', dateOfBirth: '2020-01-01' },
    }),
    400,
  );
  checkStatus(
    'invalid username at setup returns 400',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenA,
      payload: { username: 'ava__', name: 'Ava Stone', dateOfBirth: '2000-01-01' },
    }),
    400,
  );
  checkStatus(
    'non-https profile picture returns 400',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenA,
      payload: {
        username: 'ava.stone',
        name: 'Ava Stone',
        dateOfBirth: '2000-01-01',
        profilePic: 'http://example.com/a.png',
      },
    }),
    400,
  );
  const setupA = checkStatus(
    'valid setup returns 200',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenA,
      payload: {
        username: 'ava.stone',
        name: 'Ava Stone',
        dateOfBirth: '2001-04-12',
        bio: 'Building Lynk.',
        profilePic: 'https://example.com/ava.png',
      },
    }),
    200,
  );
  check('setup returns the username', setupA.json().user?.username === 'ava.stone');
  check('setup marks the profile complete', setupA.json().user?.profileSetupCompleted === true);
  check(
    'setup returns the date of birth to its owner',
    setupA.json().user?.dateOfBirth === '2001-04-12',
  );
  check('setup never returns a password hash', !setupA.body.includes('password_hash'));

  checkStatus(
    'setup cannot be called twice',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenA,
      payload: { username: 'ava.other', name: 'Ava Stone', dateOfBirth: '2001-04-12' },
    }),
    409,
  );
  checkStatus(
    'duplicate username at setup returns 409',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenB,
      payload: { username: 'AVA.STONE', name: 'Ben Cole', dateOfBirth: '1999-02-02' },
    }),
    409,
  );
  checkStatus(
    'second user completes setup',
    await call('PATCH', '/api/v1/users/me/setup', {
      token: tokenB,
      payload: { username: 'ben.cole', name: 'Ben Cole', dateOfBirth: '1999-02-02' },
    }),
    200,
  );

  console.log('\nusername change rule');
  const changed = checkStatus(
    'the first username change is allowed',
    await call('POST', '/api/v1/users/me/change-username', {
      token: tokenB,
      payload: { username: 'ben.c' },
    }),
    200,
  );
  check('the new username is stored', changed.json().user?.username === 'ben.c');
  const cooldown = checkStatus(
    'a second change inside 30 days returns 429',
    await call('POST', '/api/v1/users/me/change-username', {
      token: tokenB,
      payload: { username: 'benjamin' },
    }),
    429,
  );
  check(
    'cooldown reports the next allowed date',
    typeof cooldown.json().error?.details?.nextAllowedAt === 'string',
  );
  checkStatus(
    'PATCH /users/me cannot change the username',
    await call('PATCH', '/api/v1/users/me', { token: tokenB, payload: { username: 'sneaky' } }),
    400,
  );
  checkStatus(
    'PATCH /users/me accepts a date of birth',
    await call('PATCH', '/api/v1/users/me', {
      token: tokenA,
      payload: { dateOfBirth: '2001-04-12' },
    }),
    200,
  );

  console.log('\ndiscovery');
  const byUsername = checkStatus(
    'search by username returns 200',
    await call('GET', '/api/v1/users/search?q=ben', { token: tokenA }),
    200,
  );
  const benResult = byUsername.json().results?.find((row) => row.id === userB.user.id);
  check('search finds the other user', Boolean(benResult));
  check('search results carry the username', benResult?.username === 'ben.c');
  check('search results never include email', !byUsername.body.includes(emailB));
  check('search results never include date of birth', !byUsername.body.includes('1999-02-02'));
  check(
    'search excludes the current user',
    !byUsername.json().results?.some((row) => row.id === userA.user.id),
  );
  checkStatus(
    'search with 2 characters returns 400',
    await call('GET', '/api/v1/users/search?q=be', { token: tokenA }),
    400,
  );

  const byEmail = checkStatus(
    'search by exact email returns 200',
    await call('GET', `/api/v1/users/search?q=${encodeURIComponent(emailB)}`, { token: tokenA }),
    200,
  );
  check(
    'exact email finds the user',
    byEmail.json().results?.some((row) => row.id === userB.user.id),
  );
  const partialEmail = checkStatus(
    'search by partial email returns 200',
    await call('GET', `/api/v1/users/search?q=${encodeURIComponent(`${stamp}@`)}`, {
      token: tokenA,
    }),
    200,
  );
  check(
    'partial email does not match the email field',
    !partialEmail.json().results?.some((row) => row.id === userB.user.id),
  );

  const publicById = checkStatus(
    'GET /users/:id returns the Phase 2 fields',
    await call('GET', `/api/v1/users/${userB.user.id}`, { token: tokenA }),
    200,
  );
  check('public profile has the username', publicById.json().user?.username === 'ben.c');
  check('public profile has is_online', publicById.json().user?.isOnline === false);
  check('public profile hides email', publicById.json().user?.email === undefined);
  check('public profile hides date of birth', publicById.json().user?.dateOfBirth === undefined);

  const byName = checkStatus(
    'GET /users/username/:username returns 200',
    await call('GET', '/api/v1/users/username/ben.c', { token: tokenA }),
    200,
  );
  check('username lookup returns the right account', byName.json().user?.id === userB.user.id);
  check('username lookup hides email', byName.json().user?.email === undefined);
  check('username lookup hides date of birth', byName.json().user?.dateOfBirth === undefined);
  checkStatus(
    'unknown username returns 404',
    await call('GET', '/api/v1/users/username/nobody.here', { token: tokenA }),
    404,
  );

  console.log('\nconversation creation');
  checkStatus(
    'conversation with yourself returns 400',
    await call('POST', '/api/v1/conversations', {
      token: tokenA,
      payload: { other_user_id: userA.user.id },
    }),
    400,
  );
  checkStatus(
    'conversation with an unfinished profile returns 400',
    await call('POST', '/api/v1/conversations', {
      token: tokenA,
      payload: { other_user_id: userC.user.id },
    }),
    400,
  );
  checkStatus(
    'conversation with an unknown user returns 404',
    await call('POST', '/api/v1/conversations', {
      token: tokenA,
      payload: { other_user_id: '00000000-0000-4000-8000-000000000000' },
    }),
    404,
  );

  const created = checkStatus(
    'creating a conversation returns 201',
    await call('POST', '/api/v1/conversations', {
      token: tokenA,
      payload: { other_user_id: userB.user.id },
    }),
    201,
  );
  const conversationId = created.json().conversation?.conversation_id;
  check('the conversation has an id', typeof conversationId === 'string');
  check('the conversation reports created', created.json().created === true);
  check(
    'the other user is attached',
    created.json().conversation?.other_user?.id === userB.user.id,
  );

  const again = checkStatus(
    'creating the same conversation again returns 200',
    await call('POST', '/api/v1/conversations', {
      token: tokenB,
      payload: { other_user_id: userA.user.id },
    }),
    200,
  );
  check(
    'the same conversation comes back',
    again.json().conversation?.conversation_id === conversationId,
  );
  check('duplicate creation is not reported as created', again.json().created === false);

  const details = checkStatus(
    'GET /conversations/:id returns 200 for a participant',
    await call('GET', `/api/v1/conversations/${conversationId}`, { token: tokenA }),
    200,
  );
  check('both participants are listed', details.json().conversation?.participants?.length === 2);

  console.log('\nmessages');
  checkStatus(
    'an empty message returns 400',
    await call('POST', `/api/v1/conversations/${conversationId}/messages`, {
      token: tokenA,
      payload: { text: '' },
    }),
    400,
  );
  checkStatus(
    'a whitespace-only message returns 400',
    await call('POST', `/api/v1/conversations/${conversationId}/messages`, {
      token: tokenA,
      payload: { text: '   ' },
    }),
    400,
  );
  checkStatus(
    'a message over 5,000 characters returns 400',
    await call('POST', `/api/v1/conversations/${conversationId}/messages`, {
      token: tokenA,
      payload: { text: 'a'.repeat(5001) },
    }),
    400,
  );

  const firstMessage = checkStatus(
    'sending a message returns 201',
    await call('POST', `/api/v1/conversations/${conversationId}/messages`, {
      token: tokenA,
      payload: { text: 'Hey Ben!' },
    }),
    201,
  );
  check('the message echoes its text', firstMessage.json().message?.text === 'Hey Ben!');
  check('the message records the sender', firstMessage.json().message?.sender_id === userA.user.id);

  await sleep(1100);
  const html = checkStatus(
    'a message with HTML is accepted',
    await call('POST', `/api/v1/conversations/${conversationId}/messages`, {
      token: tokenA,
      payload: { text: '<b>hi</b> <script>alert(1)</script>there' },
    }),
    201,
  );
  check(
    'HTML tags are stripped from the stored text',
    html.json().message?.text === 'hi alert(1)there',
    html.json().message?.text,
  );

  const history = checkStatus(
    'history returns 200',
    await call('GET', `/api/v1/conversations/${conversationId}/messages?limit=1`, {
      token: tokenA,
    }),
    200,
  );
  check('history is newest first', history.json().messages?.[0]?.text === 'hi alert(1)there');
  check('history reports more pages', history.json().has_more === true);
  const cursor = history.json().next_cursor;
  check('history returns a cursor', typeof cursor === 'string');

  const older = checkStatus(
    'the cursor page returns the older message',
    await call('GET', `/api/v1/conversations/${conversationId}/messages?limit=1&cursor=${cursor}`, {
      token: tokenA,
    }),
    200,
  );
  check('the older page has the first message', older.json().messages?.[0]?.text === 'Hey Ben!');
  checkStatus(
    'an invalid cursor returns 400',
    await call('GET', `/api/v1/conversations/${conversationId}/messages?cursor=not-a-uuid`, {
      token: tokenA,
    }),
    400,
  );

  console.log('\nconversation list and unread counts');
  const listB = checkStatus(
    "the recipient's list returns 200",
    await call('GET', '/api/v1/conversations', { token: tokenB }),
    200,
  );
  const itemB = listB.json().conversations?.[0];
  check('the list has the conversation', itemB?.conversation_id === conversationId);
  check('the list exposes the other user', itemB?.other_user?.username === 'ava.stone');
  check('the list exposes the last message', itemB?.last_message?.text === 'hi alert(1)there');
  check('unread count is correct', itemB?.unread_count === 2, itemB?.unread_count);

  checkStatus(
    'marking the conversation read returns 200',
    await call('PATCH', `/api/v1/conversations/${conversationId}/read`, { token: tokenB }),
    200,
  );
  const listBAgain = await call('GET', '/api/v1/conversations', { token: tokenB });
  check('unread count drops to zero', listBAgain.json().conversations?.[0]?.unread_count === 0);

  console.log('\nauthorization');
  checkStatus(
    'a non-participant cannot read the conversation',
    await call('GET', `/api/v1/conversations/${conversationId}`, { token: tokenC }),
    403,
  );
  checkStatus(
    'a non-participant cannot read messages',
    await call('GET', `/api/v1/conversations/${conversationId}/messages`, { token: tokenC }),
    403,
  );
  checkStatus(
    'a non-participant cannot send messages',
    await call('POST', `/api/v1/conversations/${conversationId}/messages`, {
      token: tokenC,
      payload: { text: 'let me in' },
    }),
    403,
  );
  checkStatus(
    'a non-participant cannot mark the conversation read',
    await call('PATCH', `/api/v1/conversations/${conversationId}/read`, { token: tokenC }),
    403,
  );

  console.log('\nrow level security');
  const leakedMessages = await withUser(userC.user.id, (client) =>
    client.query('SELECT id FROM messages WHERE conversation_id = $1', [conversationId]),
  );
  check('messages are invisible to a non-participant', leakedMessages.rows.length === 0);
  const leakedConversations = await withUser(userC.user.id, (client) =>
    client.query('SELECT id FROM conversations WHERE id = $1', [conversationId]),
  );
  check('conversations are invisible to a non-participant', leakedConversations.rows.length === 0);
  let insertBlocked = false;
  try {
    await withUser(userC.user.id, (client) =>
      client.query('INSERT INTO messages (conversation_id, sender_id, text) VALUES ($1, $2, $3)', [
        conversationId,
        userC.user.id,
        'sneaky',
      ]),
    );
  } catch {
    insertBlocked = true;
  }
  check('RLS blocks inserts from a non-participant', insertBlocked);

  let spoofBlocked = false;
  try {
    await withUser(userA.user.id, (client) =>
      client.query('INSERT INTO messages (conversation_id, sender_id, text) VALUES ($1, $2, $3)', [
        conversationId,
        userB.user.id,
        'spoofed',
      ]),
    );
  } catch {
    spoofBlocked = true;
  }
  check('RLS blocks a spoofed sender_id', spoofBlocked);

  console.log('\nreal-time delivery');
  const socketA = ioClient(serverUrl, {
    auth: { token: tokenA },
    transports: ['websocket'],
    reconnection: false,
  });
  const socketB = ioClient(serverUrl, {
    auth: { token: tokenB },
    transports: ['websocket'],
    reconnection: false,
  });
  sockets.push(socketA, socketB);
  await Promise.all([once(socketA, 'connect'), once(socketB, 'connect')]);
  check('both clients connect', socketA.connected && socketB.connected);
  // Rooms are joined right after connect; give both clients a moment.
  await sleep(300);

  const presence = await call('GET', `/api/v1/users/${userB.user.id}`, { token: tokenA });
  check('a connected user shows as online', presence.json().user?.isOnline === true);

  const typingPromise = once(socketB, 'typing');
  socketA.emit('typing:start', { conversation_id: conversationId });
  const typing = await typingPromise;
  check(
    'typing:start reaches the other participant',
    typing.user_id === userA.user.id && typing.is_typing === true,
  );

  const incoming = once(socketB, 'message:new');
  await sleep(1100);
  const ack = await emitAck(socketA, 'message:send', {
    conversation_id: conversationId,
    text: 'live hello',
  });
  check('message:send is acknowledged', ack?.ok === true, ack);
  const delivered = await incoming;
  check('the other participant receives message:new', delivered.text === 'live hello');
  check('the event carries the conversation id', delivered.conversation_id === conversationId);

  const readEvent = once(socketA, 'message:read');
  socketB.emit('message:read', { conversation_id: conversationId });
  const readPayload = await readEvent;
  check('message:read reaches the sender', readPayload.reader_id === userB.user.id);

  const badSocket = ioClient(serverUrl, {
    auth: { token: 'not-a-jwt' },
    transports: ['websocket'],
    reconnection: false,
  });
  const badError = await once(badSocket, 'connect_error');
  check('an invalid token is rejected', badError.message === 'unauthorized');
  badSocket.close();

  const unready = ioClient(serverUrl, {
    auth: { token: tokenC },
    transports: ['websocket'],
    reconnection: false,
  });
  const unreadyError = await once(unready, 'connect_error');
  check(
    'an unfinished profile cannot open a socket',
    unreadyError.message === 'profile_setup_required',
  );
  unready.close();

  const persisted = checkStatus(
    'socket messages are persisted',
    await call('GET', `/api/v1/conversations/${conversationId}/messages?limit=5`, {
      token: tokenA,
    }),
    200,
  );
  check(
    'the socket message is in history',
    persisted.json().messages?.some((message) => message.text === 'live hello'),
  );

  for (const socket of sockets) socket.close();

  console.log('\nmessage deletion and leaving');
  const sentByA = firstMessage.json().message.message_id;
  checkStatus(
    "a user cannot delete the other user's message",
    await call('DELETE', `/api/v1/messages/${sentByA}`, { token: tokenB }),
    404,
  );
  checkStatus(
    'the sender can delete their own message',
    await call('DELETE', `/api/v1/messages/${sentByA}`, { token: tokenA }),
    200,
  );
  const afterDelete = await call(
    'GET',
    `/api/v1/conversations/${conversationId}/messages?limit=50`,
    { token: tokenB },
  );
  const deletedRow = afterDelete.json().messages?.find((message) => message.message_id === sentByA);
  check('a deleted message is flagged', deletedRow?.deleted === true);

  checkStatus(
    'leaving the conversation returns 204',
    await call('DELETE', `/api/v1/conversations/${conversationId}`, { token: tokenB }),
    204,
  );
  const listBAfterLeave = await call('GET', '/api/v1/conversations', { token: tokenB });
  check(
    'the conversation is hidden for the user who left',
    !listBAfterLeave.json().conversations?.some((item) => item.conversation_id === conversationId),
  );
  const listAAfterLeave = await call('GET', '/api/v1/conversations', { token: tokenA });
  check(
    'the other user still sees the conversation',
    listAAfterLeave.json().conversations?.some((item) => item.conversation_id === conversationId),
  );
  const reopened = checkStatus(
    'messaging again brings the conversation back',
    await call('POST', '/api/v1/conversations', {
      token: tokenB,
      payload: { other_user_id: userA.user.id },
    }),
    200,
  );
  check(
    'the same conversation is reused',
    reopened.json().conversation?.conversation_id === conversationId,
  );
  const listBReopened = await call('GET', '/api/v1/conversations', { token: tokenB });
  check(
    'the conversation is visible again',
    listBReopened.json().conversations?.some((item) => item.conversation_id === conversationId),
  );
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  for (const socket of sockets) socket.close();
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
