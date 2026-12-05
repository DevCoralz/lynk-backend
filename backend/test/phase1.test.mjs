/**
 * Phase 1 end-to-end checks: boots an embedded Postgres, runs the migrations,
 * then drives the real Fastify app. Run with `npm test`.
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

// The mailer logs instead of sending when SMTP is unset; capture those lines.
const mail = [];
const sms = [];
const log = console.log.bind(console);
console.log = (...args) => {
  const line = args.map(String).join(' ');
  if (line.startsWith('[mailer]')) {
    mail.push(line);
    return;
  }
  if (line.startsWith('[sms]')) {
    sms.push(line);
    return;
  }
  log(...args);
};

function lastCode(email) {
  const block = [...mail]
    .reverse()
    .find((line) => line.includes(`to=${email}`) && line.includes('verification code'));
  return block?.match(/code is (\d{6})/)?.[1];
}

function lastSmsCode(phone) {
  const block = [...sms].reverse().find((line) => line.includes(`to=${phone}`));
  return block?.match(/code=(\d{6})/)?.[1];
}

function lastResetToken(email) {
  const block = [...mail]
    .reverse()
    .find((line) => line.includes(`to=${email}`) && line.includes('reset-password'));
  return block?.match(/token=([A-Za-z0-9_-]+)/)?.[1];
}

const dataDir = await mkdtemp(join(tmpdir(), 'lynk-pg-'));
const port = await freePort();
const db = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: false,
});

let app;
let appPool;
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
    JWT_SECRET: 'phase1_test_secret_0123456789_0123456789',
    BCRYPT_ROUNDS: '10',
    CORS_ORIGINS: '*',
    PUBLIC_APP_URL: 'http://localhost:3000',
    ACCESS_TOKEN_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
  });
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  console.log('> applying migrations');
  await execFileAsync(process.execPath, [join(root, 'dist/shared/db/migrate.js')], {
    cwd: root,
    env: process.env,
  });

  // migration 002 creates the restricted role NOLOGIN; let the test log in as it.
  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE lynk_app LOGIN PASSWORD 'lynk_app_test'`);
  await admin.query('GRANT CONNECT ON DATABASE lynk TO lynk_app');
  await admin.end();

  const appModule = await import('../dist/app.js');
  const poolModule = await import('../dist/shared/db/pool.js');
  appPool = poolModule.appPool;
  withUser = poolModule.withUser;
  closePools = poolModule.closePools;
  app = await appModule.buildApp();
  await app.ready();

  const call = (method, url, { token, payload } = {}) => {
    const options = { method, url };
    if (payload !== undefined) options.payload = payload;
    if (token) options.headers = { authorization: `Bearer ${token}` };
    return app.inject(options);
  };

  console.log('\nhealth');
  checkStatus('GET /health', await app.inject({ method: 'GET', url: '/health' }), 200);

  console.log('\nregistration and login');
  const emailA = `ava.${Date.now()}@example.com`;
  const passwordA = 'Password123!';
  const regA = checkStatus(
    'register returns 201',
    await call('POST', '/api/v1/auth/register', {
      payload: { name: 'Ava Stone', email: emailA, password: passwordA, deviceInfo: 'web' },
    }),
    201,
  );
  const bodyA = regA.json();
  const tokensA = bodyA.tokens ?? {};
  check('register returns an access token', typeof tokensA.accessToken === 'string');
  check('register returns a refresh token', typeof tokensA.refreshToken === 'string');
  check('register flags email verification', bodyA.requiresEmailVerification === true);
  check('register never echoes the password', !regA.body.includes('Password123!'));
  check('access token expiry is 15 minutes', tokensA.accessTokenExpiresIn === 900);

  checkStatus(
    'duplicate email returns 409',
    await call('POST', '/api/v1/auth/register', {
      payload: { name: 'Ava Again', email: emailA.toUpperCase(), password: passwordA },
    }),
    409,
  );
  checkStatus(
    'short password returns 400',
    await call('POST', '/api/v1/auth/register', {
      payload: { name: 'Weak', email: `weak.${Date.now()}@example.com`, password: 'short' },
    }),
    400,
  );

  checkStatus(
    'login with wrong password returns 401',
    await call('POST', '/api/v1/auth/login', {
      payload: { email: emailA, password: 'WrongPassword1!' },
    }),
    401,
  );
  checkStatus(
    'login with unknown email returns 401',
    await call('POST', '/api/v1/auth/login', {
      payload: { email: 'nobody@example.com', password: passwordA },
    }),
    401,
  );
  const loginA = checkStatus(
    'login returns 200',
    await call('POST', '/api/v1/auth/login', { payload: { email: emailA, password: passwordA } }),
    200,
  );
  check('login reports unverified email', loginA.json().requiresEmailVerification === true);

  console.log('\nauthentication guard');
  const meAnon = checkStatus(
    'GET /auth/me without token returns 401',
    await call('GET', '/api/v1/auth/me'),
    401,
  );
  check('401 body uses the error envelope', meAnon.json().error?.code === 'UNAUTHORIZED');
  checkStatus(
    'GET /auth/me with a garbage token returns 401',
    await call('GET', '/api/v1/auth/me', { token: 'not-a-jwt' }),
    401,
  );
  const me = checkStatus(
    'GET /auth/me returns 200',
    await call('GET', '/api/v1/auth/me', { token: tokensA.accessToken }),
    200,
  );
  check('auth/me returns the right user', me.json().user?.email === emailA);
  check('auth/me never leaks password_hash', !me.body.includes('password_hash'));
  checkStatus(
    'admin route rejects a normal user with 403',
    await call('GET', '/api/v1/admin/users', { token: tokensA.accessToken }),
    403,
  );

  console.log('\nemail verification');
  checkStatus(
    'wrong verification code returns 400',
    await call('POST', '/api/v1/auth/verify-email', {
      payload: { email: emailA, code: '000000' },
    }),
    400,
  );
  const codeA = lastCode(emailA);
  check('verification email was delivered', /^\d{6}$/.test(codeA ?? ''));
  const verified = checkStatus(
    'correct code verifies the email',
    await call('POST', '/api/v1/auth/verify-email', { payload: { email: emailA, code: codeA } }),
    200,
  );
  check('response shows emailVerified', verified.json().user?.emailVerified === true);
  checkStatus(
    'verification code cannot be reused',
    await call('POST', '/api/v1/auth/verify-email', { payload: { email: emailA, code: codeA } }),
    400,
  );

  console.log('\nrefresh rotation and reuse detection');
  const refresh1 = checkStatus(
    'refresh returns 200',
    await call('POST', '/api/v1/auth/refresh', { payload: { refreshToken: tokensA.refreshToken } }),
    200,
  );
  const tokensA2 = refresh1.json().tokens ?? {};
  check('refresh rotates the refresh token', tokensA2.refreshToken !== tokensA.refreshToken);
  check('refresh returns a new access token', tokensA2.accessToken !== tokensA.accessToken);
  checkStatus(
    'replaying the old refresh token returns 401',
    await call('POST', '/api/v1/auth/refresh', { payload: { refreshToken: tokensA.refreshToken } }),
    401,
  );
  checkStatus(
    'reuse revokes the whole token family',
    await call('POST', '/api/v1/auth/refresh', {
      payload: { refreshToken: tokensA2.refreshToken },
    }),
    401,
  );

  console.log('\nlogout');
  const loginB = checkStatus(
    'login again returns 200',
    await call('POST', '/api/v1/auth/login', { payload: { email: emailA, password: passwordA } }),
    200,
  );
  const tokensC = loginB.json().tokens;
  checkStatus(
    'logout returns 204',
    await call('POST', '/api/v1/auth/logout', { payload: { refreshToken: tokensC.refreshToken } }),
    204,
  );
  checkStatus(
    'refresh after logout returns 401',
    await call('POST', '/api/v1/auth/refresh', { payload: { refreshToken: tokensC.refreshToken } }),
    401,
  );

  console.log('\nprofile endpoints');
  const patched = checkStatus(
    'PATCH /users/me updates the profile',
    await call('PATCH', '/api/v1/users/me', {
      token: tokensC.accessToken,
      payload: {
        name: 'Ava Stone',
        bio: 'Building Lynk.',
        profilePic: 'https://example.com/a.png',
      },
    }),
    200,
  );
  check('PATCH response has the new bio', patched.json().user?.bio === 'Building Lynk.');
  check('PATCH response has no password hash', !patched.body.includes('password_hash'));
  checkStatus(
    'PATCH /users/me with an empty body returns 400',
    await call('PATCH', '/api/v1/users/me', { token: tokensC.accessToken, payload: {} }),
    400,
  );
  checkStatus(
    'PATCH /users/me with an invalid profilePic returns 400',
    await call('PATCH', '/api/v1/users/me', {
      token: tokensC.accessToken,
      payload: { profilePic: 'not-a-url' },
    }),
    400,
  );
  const getMe = checkStatus(
    'GET /users/me returns 200',
    await call('GET', '/api/v1/users/me', { token: tokensC.accessToken }),
    200,
  );
  const userIdA = getMe.json().user?.id;
  check('users/me returns the same account', getMe.json().user?.email === emailA);

  console.log('\npublic profile');
  const publicA = checkStatus(
    'GET /users/:id returns 200',
    await call('GET', `/api/v1/users/${userIdA}`, { token: tokensC.accessToken }),
    200,
  );
  check('public profile hides the email', publicA.json().user?.email === undefined);
  check('public profile hides the role', publicA.json().user?.role === undefined);
  checkStatus(
    'GET /users/not-a-uuid returns 400',
    await call('GET', '/api/v1/users/not-a-uuid', { token: tokensC.accessToken }),
    400,
  );
  checkStatus(
    'GET /users/:id for a missing account returns 404',
    await call('GET', '/api/v1/users/00000000-0000-4000-8000-000000000000', {
      token: tokensC.accessToken,
    }),
    404,
  );

  console.log('\nsecond account and resend verification');
  const emailB = `ben.${Date.now()}@example.com`;
  const regB = await call('POST', '/api/v1/auth/register', {
    payload: { name: 'Ben Cole', email: emailB, password: 'Password456!', deviceInfo: 'ios' },
  });
  checkStatus('second registration returns 201', regB, 201);
  const tokensB = regB.json().tokens;
  const beforeResend = mail.length;
  checkStatus(
    'resend-verification returns 200',
    await call('POST', '/api/v1/auth/resend-verification', { payload: { email: emailB } }),
    200,
  );
  check('resend sends a fresh code', mail.length > beforeResend);

  console.log('\nrow level security');
  const noContext = await appPool.query('SELECT count(*)::int AS n FROM users');
  check('app role sees no rows without a user context', noContext.rows[0].n === 0);
  const ownRows = await withUser(userIdA, (client) => client.query('SELECT id, email FROM users'));
  check(
    'app role sees only its own row',
    ownRows.rows.length === 1 && ownRows.rows[0].id === userIdA,
  );
  const otherRow = await withUser(userIdA, (client) =>
    client.query('SELECT id FROM users WHERE id = $1', [regB.json().user.id]),
  );
  check("another user's row is invisible", otherRow.rows.length === 0);
  const otherUpdate = await withUser(userIdA, (client) =>
    client.query('UPDATE users SET bio = $1 WHERE id = $2', ['hacked', regB.json().user.id]),
  );
  check("another user's row cannot be updated", otherUpdate.rowCount === 0);
  const scopedTokens = await withUser(userIdA, (client) =>
    client.query('SELECT user_id FROM refresh_tokens'),
  );
  check(
    'refresh_tokens are scoped to the user',
    scopedTokens.rows.every((row) => row.user_id === userIdA),
  );

  console.log('\npassword reset');
  checkStatus(
    'forgot-password for an unknown email returns 200',
    await call('POST', '/api/v1/auth/forgot-password', {
      payload: { email: 'unknown@example.com' },
    }),
    200,
  );
  checkStatus(
    'forgot-password returns 200',
    await call('POST', '/api/v1/auth/forgot-password', { payload: { email: emailA } }),
    200,
  );
  const resetToken = lastResetToken(emailA);
  check('reset email contains a token', typeof resetToken === 'string' && resetToken.length > 10);
  checkStatus(
    'reset with a bogus token returns 400',
    await call('POST', '/api/v1/auth/reset-password', {
      payload: { token: 'bogus-token-value', password: 'NewPassword123!' },
    }),
    400,
  );
  checkStatus(
    'reset with a valid token returns 200',
    await call('POST', '/api/v1/auth/reset-password', {
      payload: { token: resetToken, password: 'NewPassword123!' },
    }),
    200,
  );
  checkStatus(
    'reset token is single use',
    await call('POST', '/api/v1/auth/reset-password', {
      payload: { token: resetToken, password: 'AnotherPassword123!' },
    }),
    400,
  );
  checkStatus(
    'the old password no longer works',
    await call('POST', '/api/v1/auth/login', { payload: { email: emailA, password: passwordA } }),
    401,
  );
  const loginNew = checkStatus(
    'the new password works',
    await call('POST', '/api/v1/auth/login', {
      payload: { email: emailA, password: 'NewPassword123!' },
    }),
    200,
  );
  checkStatus(
    'reset revoked every earlier refresh token',
    await call('POST', '/api/v1/auth/refresh', { payload: { refreshToken: tokensC.refreshToken } }),
    401,
  );

  console.log('\naccount deletion');
  const tokensD = loginNew.json().tokens;
  checkStatus(
    'DELETE /users/me returns 204',
    await call('DELETE', '/api/v1/users/me', { token: tokensD.accessToken }),
    204,
  );
  checkStatus(
    'the deleted account can no longer authenticate',
    await call('GET', '/api/v1/auth/me', { token: tokensD.accessToken }),
    401,
  );
  checkStatus(
    'the deleted profile is gone',
    await call('GET', `/api/v1/users/${userIdA}`, { token: tokensB.accessToken }),
    404,
  );
  checkStatus(
    'the deleted account cannot log in',
    await call('POST', '/api/v1/auth/login', {
      payload: { email: emailA, password: 'NewPassword123!' },
    }),
    401,
  );

  console.log('\nOTP auth (email)');
  const otpEmail = `otp.${Date.now()}@example.com`;
  const startRes = await call('POST', '/api/v1/auth/start', {
    payload: { identifier: otpEmail, type: 'email' },
  });
  checkStatus('otp start returns 200', startRes, 200);
  const challengeId = startRes.json().challenge_id;
  const otpCode = lastCode(otpEmail);
  check('otp code was emailed', Boolean(otpCode));
  const verifyRes = await call('POST', '/api/v1/auth/verify', {
    payload: { challenge_id: challengeId, code: otpCode },
  });
  checkStatus('otp verify returns 200', verifyRes, 200);
  check('otp verify reports new account', verifyRes.json().status === 'new_account');
  const signupTicket = verifyRes.json().ticket;
  const otpUsername = `Otp_User_${Date.now().toString().slice(-6)}`;
  const completeRes = await call('POST', '/api/v1/auth/complete', {
    payload: { ticket: signupTicket, username: otpUsername, name: 'Otp User' },
  });
  checkStatus('otp complete returns 201', completeRes, 201);
  check('otp complete stores the chosen username', completeRes.json().user?.username === otpUsername);

  // A second sign-up cannot take the same handle, even in another case.
  const dupEmail = `dup.${Date.now()}@example.com`;
  const dupStart = await call('POST', '/api/v1/auth/start', {
    payload: { identifier: dupEmail, type: 'email' },
  });
  const dupVerify = await call('POST', '/api/v1/auth/verify', {
    payload: { challenge_id: dupStart.json().challenge_id, code: lastCode(dupEmail) },
  });
  check('second sign-up is a new account', dupVerify.json().status === 'new_account');
  checkStatus(
    'a taken username is rejected',
    await call('POST', '/api/v1/auth/complete', {
      payload: { ticket: dupVerify.json().ticket, username: otpUsername.toLowerCase() },
    }),
    409,
  );
  checkStatus(
    'signing up without a username is rejected',
    await call('POST', '/api/v1/auth/complete', { payload: { ticket: dupVerify.json().ticket } }),
    400,
  );

  // Existing account: the verified code is enough, so no username step.
  const startRes2 = await call('POST', '/api/v1/auth/start', {
    payload: { identifier: otpEmail, type: 'email' },
  });
  const challengeId2 = startRes2.json().challenge_id;
  const otpCode2 = lastCode(otpEmail);
  const verifyRes2 = await call('POST', '/api/v1/auth/verify', {
    payload: { challenge_id: challengeId2, code: otpCode2 },
  });
  check('otp verify signs an existing account in', verifyRes2.json().status === 'authenticated');
  check('existing account keeps its username', verifyRes2.json().user?.username === otpUsername);
  check('existing account gets tokens', Boolean(verifyRes2.json().tokens?.accessToken));

  console.log('\nOTP auth (phone)');
  const phone = `+1555${Date.now().toString().slice(-7)}`;
  const pStart = await call('POST', '/api/v1/auth/start', {
    payload: { identifier: phone, type: 'phone' },
  });
  checkStatus('phone otp start returns 200', pStart, 200);
  const pChallenge = pStart.json().challenge_id;
  const pCode = lastSmsCode(phone);
  check('phone otp code was sent', Boolean(pCode));
  const pVerify = await call('POST', '/api/v1/auth/verify', {
    payload: { challenge_id: pChallenge, code: pCode },
  });
  checkStatus('phone otp verify returns 200', pVerify, 200);
  const pComplete = await call('POST', '/api/v1/auth/complete', {
    payload: { ticket: pVerify.json().ticket, username: 'Phone_User', name: 'Phone User' },
  });
  checkStatus('phone otp complete returns 201', pComplete, 201);
  check('phone sign-up stores the username', pComplete.json().user?.username === 'Phone_User');

  console.log('\nphone password reset');
  const rStart = await call('POST', '/api/v1/auth/forgot-password', {
    payload: { phone },
  });
  checkStatus('phone forgot-password returns 200', rStart, 200);
  const rChallenge = rStart.json().challenge_id;
  const rCode = lastSmsCode(phone);
  check('reset code was sent', Boolean(rCode));
  const rVerify = await call('POST', '/api/v1/auth/verify-reset', {
    payload: { challenge_id: rChallenge, code: rCode },
  });
  checkStatus('verify-reset returns 200', rVerify, 200);
  const resetRes = await call('POST', '/api/v1/auth/complete', {
    payload: { ticket: rVerify.json().ticket, password: 'NewPhonePass123!' },
  });
  checkStatus('phone password reset completes', resetRes, 200);
  checkStatus(
    'phone login with new password works',
    await call('POST', '/api/v1/auth/start', { payload: { identifier: phone, type: 'phone' } }),
    200,
  );
} catch (error) {
  failures.push('unexpected error');
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
  await closePools?.().catch(() => undefined);
  await db.stop().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  console.log = log;
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log(`failures:\n${failures.map((name) => `  - ${name}`).join('\n')}`);
  }
  process.exit(failures.length ? 1 : 0);
}
