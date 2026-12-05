import type { FastifyInstance } from 'fastify';
import {
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  otpCompleteSchema,
  otpStartSchema,
  otpVerifySchema,
  registerSchema,
  refreshSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './schemas.js';
import { config } from '../../shared/config.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, conflict, tooManyRequests, unauthorized } from '../../shared/lib/errors.js';
import { sendVerificationCode } from '../../shared/mailer.js';
import { hashPassword, verifyPassword } from '../../shared/lib/password.js';
import {
  createRefreshToken,
  createResetToken,
  createVerificationCode,
  refreshTokenExpiry,
  sha256,
  signAccessToken,
  type Role,
} from '../../shared/lib/tokens.js';
import { SELF_COLUMNS, serializeSelf } from '../../shared/lib/user.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { sendPasswordReset } from '../../shared/mailer.js';

function readCookie(request: { headers: { cookie?: string } }, name: string): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  const match = header.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  if (!match || !match[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function setRefreshCookie(
  reply: { header: (k: string, v: string) => unknown },
  token: string,
  expiresAt: string,
) {
  const secure = process.env.NODE_ENV === 'production';
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const parts = [
    `lynk_refresh=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  reply.header('Set-Cookie', parts.join('; '));
}

function clearRefreshCookie(reply: { header: (k: string, v: string) => unknown }) {
  reply.header('Set-Cookie', 'lynk_refresh=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

type SessionUser = {
  id: string;
  email: string;
  role: Role;
  email_verified: boolean;
};

async function createRefreshTokenRecord(
  userId: string,
  deviceInfo: string,
): Promise<{ token: string; expiresAt: Date }> {
  const { token, hash } = createRefreshToken();
  const expiresAt = refreshTokenExpiry();

  await withUser(userId, async (client) => {
    await client.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, device_info, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [userId, hash, deviceInfo, expiresAt],
    );
  });

  return { token, expiresAt };
}

async function issueSession(user: SessionUser, deviceInfo: string) {
  const accessToken = await signAccessToken({
    user_id: user.id,
    email: user.email,
    role: user.role,
    email_verified: user.email_verified,
  });
  const refresh = await createRefreshTokenRecord(user.id, deviceInfo);

  return {
    accessToken,
    refreshToken: refresh.token,
    tokenType: 'Bearer' as const,
    accessTokenExpiresIn: 15 * 60,
    refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
  };
}

/** Revokes every live refresh token for a user (logout-all, password reset, token reuse). */
async function revokeAllRefreshTokens(userId: string): Promise<void> {
  await withUser(userId, async (client) => {
    await client.query(
      'UPDATE refresh_tokens SET is_revoked = true WHERE user_id = $1 AND is_revoked = false',
      [userId],
    );
  });
}

async function sendNewVerificationCode(userId: string, email: string): Promise<void> {
  const { code, hash } = createVerificationCode();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

  await withUser(userId, async (client) => {
    await client.query(
      `UPDATE email_verifications SET is_used = true
       WHERE user_id = $1 AND is_used = false`,
      [userId],
    );
    await client.query(
      `INSERT INTO email_verifications (user_id, code, expires_at) VALUES ($1, $2, $3)`,
      [userId, hash, expiresAt],
    );
  });

  await sendVerificationCode(email, code);
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // ------------------------------------------------------------- register
  app.post(
    '/auth/register',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = registerSchema.parse(request.body);

      const existing = await systemPool.query('SELECT id FROM users WHERE lower(email) = $1', [
        body.email,
      ]);
      if (existing.rowCount) {
        throw conflict('An account with this email already exists');
      }

      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(body.password);

      // Registration inserts its own row, so the RLS context is the new user id.
      await withUser(userId, async (client) => {
        await client.query(
          `INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4)`,
          [userId, body.name, body.email, passwordHash],
        );
      });

      await sendNewVerificationCode(userId, body.email);

      const user = { id: userId, email: body.email, role: 'user' as Role, email_verified: false };
      const tokens = await issueSession(user, body.deviceInfo ?? 'web');
      setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);

      return reply.status(201).send({
        user: {
          id: userId,
          name: body.name,
          email: body.email,
          emailVerified: false,
          role: 'user',
          profilePic: null,
          bio: null,
        },
        tokens,
        // Clients show the verification screen next.
        requiresEmailVerification: true,
      });
    },
  );

  // ---------------------------------------------------------------- login
  app.post(
    '/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = loginSchema.parse(request.body);

      const { rows } = await systemPool.query(
        `SELECT ${SELF_COLUMNS}, password_hash, failed_login_attempts, locked_until
         FROM users WHERE lower(email) = $1`,
        [body.email],
      );
      const row = rows[0];

      // Same response for unknown email and wrong password, so accounts can't be enumerated.
      if (!row) {
        throw unauthorized('Invalid email or password');
      }

      // Per-account lockout: too many consecutive failures temporarily block login.
      if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
        throw tooManyRequests(
          'Account is temporarily locked due to too many failed login attempts',
        );
      }
      // Expired lock: clear the counter so the user gets a fresh window.
      if (row.locked_until && new Date(row.locked_until).getTime() <= Date.now()) {
        await systemPool.query(
          'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1',
          [row.id],
        );
        row.failed_login_attempts = 0;
        row.locked_until = null;
      }

      const ok = await verifyPassword(body.password, row.password_hash);
      if (!ok) {
        const attempts = (row.failed_login_attempts ?? 0) + 1;
        let lockedUntil = null;
        if (attempts >= 5) lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
        await systemPool.query(
          'UPDATE users SET failed_login_attempts = $2, locked_until = $3, updated_at = now() WHERE id = $1',
          [row.id, attempts, lockedUntil],
        );
        throw unauthorized('Invalid email or password');
      }

      // Success: reset the failure counter.
      if ((row.failed_login_attempts ?? 0) > 0 || row.locked_until) {
        await systemPool.query(
          'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1',
          [row.id],
        );
      }

      const tokens = await issueSession(
        {
          id: row.id,
          email: row.email,
          role: row.role as Role,
          email_verified: row.email_verified,
        },
        body.deviceInfo ?? 'web',
      );
      setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);

      return reply.send({
        user: serializeSelf(row),
        tokens,
        requiresEmailVerification: !row.email_verified,
      });
    },
  );

  // -------------------------------------------------------------- refresh
  app.post(
    '/auth/refresh',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = refreshSchema.parse(request.body ?? {});
      const refreshToken = body.refreshToken ?? readCookie(request, 'lynk_refresh');
      if (!refreshToken) throw unauthorized('Invalid refresh token');
      const tokenHash = sha256(refreshToken);

      const { rows } = await systemPool.query(
        `SELECT rt.id, rt.user_id, rt.is_revoked, rt.expires_at,
                u.email, u.role, u.email_verified
         FROM refresh_tokens rt
         JOIN users u ON u.id = rt.user_id
         WHERE rt.token_hash = $1`,
        [tokenHash],
      );
      const record = rows[0];

      if (!record) {
        throw unauthorized('Invalid refresh token');
      }

      // Reuse of an already-rotated token means it leaked: drop the whole family.
      if (record.is_revoked) {
        await revokeAllRefreshTokens(record.user_id);
        throw unauthorized('Refresh token has been revoked');
      }

      if (new Date(record.expires_at).getTime() <= Date.now()) {
        throw unauthorized('Refresh token has expired');
      }

      // Rotation: this token dies, a new one takes its place.
      await withUser(record.user_id, async (client) => {
        const updated = await client.query(
          'UPDATE refresh_tokens SET is_revoked = true WHERE id = $1 AND is_revoked = false',
          [record.id],
        );
        if (!updated.rowCount) {
          throw unauthorized('Refresh token has been revoked');
        }
      });

      const tokens = await issueSession(
        {
          id: record.user_id,
          email: record.email,
          role: record.role as Role,
          email_verified: record.email_verified,
        },
        body.deviceInfo ?? 'web',
      );

      setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);
      return reply.send({ tokens });
    },
  );

  // --------------------------------------------------------------- logout
  app.post('/auth/logout', async (request, reply) => {
    const body = logoutSchema.parse(request.body ?? {});
    const refreshToken = body.refreshToken ?? readCookie(request, 'lynk_refresh');

    if (refreshToken) {
      await systemPool.query('UPDATE refresh_tokens SET is_revoked = true WHERE token_hash = $1', [
        sha256(refreshToken),
      ]);
    }
    clearRefreshCookie(reply);

    return reply.status(204).send();
  });

  // ------------------------------------------------------ forgot password
  app.post(
    '/auth/forgot-password',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = forgotPasswordSchema.parse(request.body);

      if (body.phone) {
        const { code, hash } = createVerificationCode();
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
        const { rows } = await systemPool.query(
          `INSERT INTO auth_challenges (identifier_type, identifier, code, expires_at)
           VALUES ('phone', $1, $2, $3) RETURNING id`,
          [body.phone, hash, expiresAt],
        );
        // Dev-only SMS delivery.
        if (config.isProduction) {
          // Still respond generically; delivery must be configured.
        } else {
          console.log(`[sms] to=${body.phone} code=${code}`);
        }
        return reply.send({ challenge_id: rows[0].id, expires_in: 15 * 60 });
      }

      const { rows } = await systemPool.query('SELECT id FROM users WHERE lower(email) = $1', [
        body.email,
      ]);
      const row = rows[0];

      if (row) {
        const { token, hash } = createResetToken();
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

        await withUser(row.id, async (client) => {
          await client.query(
            'UPDATE password_resets SET is_used = true WHERE user_id = $1 AND is_used = false',
            [row.id],
          );
          await client.query(
            'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
            [row.id, hash, expiresAt],
          );
        });

        await sendPasswordReset(body.email!, token);
      }

      // Always the same answer: never reveal whether an email is registered.
      return reply.send({});
    },
  );

  // ------------------------------------------------------- reset password
  app.post(
    '/auth/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = resetPasswordSchema.parse(request.body);

      const { rows } = await systemPool.query(
        `SELECT id, user_id FROM password_resets
         WHERE token_hash = $1 AND is_used = false AND expires_at > now()`,
        [sha256(body.token)],
      );
      const reset = rows[0];
      if (!reset) {
        throw badRequest('This reset link is invalid or has expired');
      }

      const passwordHash = await hashPassword(body.password);

      await withUser(reset.user_id, async (client) => {
        const used = await client.query(
          'UPDATE password_resets SET is_used = true WHERE id = $1 AND is_used = false',
          [reset.id],
        );
        if (!used.rowCount) {
          throw badRequest('This reset link is invalid or has expired');
        }
        await client.query(
          'UPDATE users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $2',
          [passwordHash, reset.user_id],
        );
        // A password reset signs the account out everywhere.
        await client.query(
          'UPDATE refresh_tokens SET is_revoked = true WHERE user_id = $1 AND is_revoked = false',
          [reset.user_id],
        );
      });

      return reply.send({});
    },
  );

  // ---------------------------------------------------------- verify email
  app.post(
    '/auth/verify-email',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = verifyEmailSchema.parse(request.body);

      const { rows } = await systemPool.query(
        `SELECT id, email, email_verified, role FROM users WHERE lower(email) = $1`,
        [body.email],
      );
      const user = rows[0];
      if (!user) {
        throw badRequest('Invalid or expired verification code');
      }

      const verification = await withUser(user.id, async (client) => {
        const { rows: codes } = await client.query(
          `SELECT id FROM email_verifications
           WHERE user_id = $1 AND code = $2 AND is_used = false AND expires_at > now()
           ORDER BY created_at DESC LIMIT 1`,
          [user.id, sha256(body.code)],
        );
        if (!codes[0]) {
          return null;
        }

        await client.query('UPDATE email_verifications SET is_used = true WHERE id = $1', [
          codes[0].id,
        ]);
        const { rows: updated } = await client.query(
          `UPDATE users SET email_verified = true WHERE id = $1 RETURNING ${SELF_COLUMNS}`,
          [user.id],
        );
        return updated[0] ?? null;
      });

      if (!verification) {
        throw badRequest('Invalid or expired verification code');
      }

      return reply.send({ user: serializeSelf(verification) });
    },
  );

  // ------------------------------------------------- send a new code
  app.post(
    '/auth/resend-verification',
    { config: { rateLimit: { max: 3, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const body = forgotPasswordSchema.parse(request.body); // { email }

      const { rows } = await systemPool.query(
        'SELECT id, email_verified FROM users WHERE lower(email) = $1',
        [body.email!],
      );
      const user = rows[0];

      if (user && !user.email_verified) {
        await sendNewVerificationCode(user.id, body.email!);
      }

      return reply.send({});
    },
  );

  // ------------------------------------------------------------- auth/me
  app.get('/auth/me', { preHandler: authMiddleware }, async (request, reply) => {
    const { user_id } = currentUser(request);

    const { rows } = await withUser(user_id, (client) =>
      client.query(`SELECT ${SELF_COLUMNS} FROM users WHERE id = $1`, [user_id]),
    );

    if (!rows[0]) {
      throw unauthorized('Account no longer exists');
    }

    return reply.send({ user: serializeSelf(rows[0]) });
  });

  // ------------------------------------------------------------- OTP start
  app.post(
    '/auth/start',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = otpStartSchema.parse(request.body);

      const type = body.type ?? (body.identifier.includes('@') ? 'email' : 'phone');
      // Clients may send "+234 803 123 4567"; store one canonical form.
      const identifier =
        type === 'email'
          ? body.identifier.trim().toLowerCase()
          : body.identifier.trim().replace(/[\s()-]/g, '');

      if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
        throw badRequest('Invalid email address');
      }
      if (type === 'phone' && !/^\+?[0-9]{7,15}$/.test(identifier)) {
        throw badRequest('Invalid phone number');
      }

      const { code, hash } = createVerificationCode();
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
      const { rows } = await systemPool.query(
        `INSERT INTO auth_challenges (identifier_type, identifier, code, expires_at)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [type, identifier, hash, expiresAt],
      );

      if (type === 'email') {
        await sendVerificationCode(identifier, code);
      } else {
        // Dev fallback: no SMS provider wired yet; log the code.
        if (config.isProduction) {
          throw new Error('SMS is not configured; cannot deliver code');
        }
        console.log(`[sms] to=${identifier} code=${code}`);
      }

      return reply.send({ challenge_id: rows[0].id, expires_in: 15 * 60 });
    },
  );

  // ----------------------------------------------------------- OTP verify
  app.post(
    '/auth/verify',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = otpVerifySchema.parse(request.body);

      const { rows } = await systemPool.query(
        `SELECT id, identifier_type, identifier, code, expires_at, is_used
         FROM auth_challenges WHERE id = $1`,
        [body.challenge_id],
      );
      const challenge = rows[0];
      if (!challenge || challenge.is_used) {
        throw unauthorized('Invalid or expired code');
      }
      if (new Date(challenge.expires_at).getTime() <= Date.now()) {
        throw unauthorized('Invalid or expired code');
      }
      if (sha256(body.code) !== challenge.code) {
        throw unauthorized('Invalid or expired code');
      }

      await systemPool.query('UPDATE auth_challenges SET is_used = true WHERE id = $1', [
        body.challenge_id,
      ]);

      const type = challenge.identifier_type as 'email' | 'phone';
      const identifier = challenge.identifier as string;

      const userQuery =
        type === 'email'
          ? `SELECT ${SELF_COLUMNS}, password_hash FROM users WHERE lower(email) = $1`
          : `SELECT ${SELF_COLUMNS}, password_hash FROM users WHERE phone = $1`;
      const { rows: userRows } = await systemPool.query(userQuery, [identifier]);
      const user = userRows[0];

      // A verified code is enough for an account that already exists: no username
      // step, no password prompt. Clients send these straight to the chat.
      if (user) {
        const tokens = await issueSession(
          {
            id: user.id,
            email: user.email ?? '',
            role: user.role as Role,
            email_verified: user.email_verified ?? true,
          },
          'web',
        );
        setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);
        return reply.send({
          status: 'authenticated',
          user: serializeSelf(user),
          tokens,
        });
      }

      const { rows: ticketRows } = await systemPool.query(
        `INSERT INTO auth_tickets (identifier_type, identifier, purpose, expires_at)
         VALUES ($1, $2, 'signup', $3) RETURNING id`,
        [type, identifier, new Date(Date.now() + 10 * 60 * 1000)],
      );
      return reply.send({
        status: 'new_account',
        ticket: ticketRows[0].id,
      });
    },
  );

  // -------------------------------------------------------- OTP verify (reset)
  app.post(
    '/auth/verify-reset',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = otpVerifySchema.parse(request.body);

      const { rows } = await systemPool.query(
        `SELECT id, identifier_type, identifier, code, expires_at, is_used
         FROM auth_challenges WHERE id = $1`,
        [body.challenge_id],
      );
      const challenge = rows[0];
      if (!challenge || challenge.is_used) throw unauthorized('Invalid or expired code');
      if (new Date(challenge.expires_at).getTime() <= Date.now())
        throw unauthorized('Invalid or expired code');
      if (sha256(body.code) !== challenge.code) throw unauthorized('Invalid or expired code');

      await systemPool.query('UPDATE auth_challenges SET is_used = true WHERE id = $1', [
        body.challenge_id,
      ]);

      const type = challenge.identifier_type as 'email' | 'phone';
      const identifier = challenge.identifier as string;
      const userQuery =
        type === 'email'
          ? 'SELECT id FROM users WHERE lower(email) = $1'
          : 'SELECT id FROM users WHERE phone = $1';
      const { rows: userRows } = await systemPool.query(userQuery, [identifier]);
      const user = userRows[0];
      if (!user) throw unauthorized('Invalid or expired code');

      const { rows: ticketRows } = await systemPool.query(
        `INSERT INTO auth_tickets (identifier_type, identifier, user_id, purpose, expires_at)
         VALUES ($1, $2, $3, 'reset', $4) RETURNING id`,
        [type, identifier, user.id, new Date(Date.now() + 10 * 60 * 1000)],
      );
      return reply.send({ status: 'reset', ticket: ticketRows[0].id });
    },
  );

  // -------------------------------------------------------- OTP complete
  app.post(
    '/auth/complete',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = otpCompleteSchema.parse(request.body);

      const { rows: ticketRows } = await systemPool.query(
        `SELECT id, identifier_type, identifier, user_id, purpose, expires_at, is_used
         FROM auth_tickets WHERE id = $1`,
        [body.ticket],
      );
      const ticket = ticketRows[0];
      if (!ticket || ticket.is_used) {
        throw unauthorized('Invalid or expired ticket');
      }
      if (new Date(ticket.expires_at).getTime() <= Date.now()) {
        throw unauthorized('Invalid or expired ticket');
      }

      const type = ticket.identifier_type as 'email' | 'phone';
      const identifier = ticket.identifier as string;

      if (ticket.purpose === 'signup') {
        // New accounts pick their handle here; existing ones never reach this.
        if (!body.username) {
          throw badRequest('A username is required to finish signing up');
        }

        const taken = await systemPool.query('SELECT 1 FROM users WHERE lower(username) = $1', [
          body.username.toLowerCase(),
        ]);
        if (taken.rowCount) {
          throw conflict('That username is already taken');
        }

        const userId = crypto.randomUUID();
        const passwordHash = body.password ? await hashPassword(body.password) : null;
        const name = body.name?.trim() || body.username;

        try {
          await withUser(userId, async (client) => {
            if (type === 'email') {
              await client.query(
                `INSERT INTO users (id, name, email, password_hash, email_verified, username)
                 VALUES ($1, $2, $3, $4, true, $5)`,
                [userId, name, identifier, passwordHash, body.username],
              );
            } else {
              await client.query(
                `INSERT INTO users (id, name, phone, password_hash, username)
                 VALUES ($1, $2, $3, $4, $5)`,
                [userId, name, identifier, passwordHash, body.username],
              );
            }
          });
        } catch (error) {
          // Two sign-ups can race for the same handle; the unique index decides.
          if ((error as { code?: string }).code === '23505') {
            throw conflict('That username is already taken');
          }
          throw error;
        }

        await systemPool.query('UPDATE auth_tickets SET is_used = true WHERE id = $1', [
          body.ticket,
        ]);

        const tokens = await issueSession(
          {
            id: userId,
            email: type === 'email' ? identifier : '',
            role: 'user' as Role,
            email_verified: type === 'email',
          },
          'web',
        );
        setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);

        const { rows: selfRows } = await systemPool.query(
          `SELECT ${SELF_COLUMNS} FROM users WHERE id = $1`,
          [userId],
        );
        return reply.status(201).send({
          user: serializeSelf(selfRows[0]),
          tokens,
          requiresEmailVerification: false,
        });
      }

      // login purpose
      if (!ticket.user_id) {
        throw unauthorized('Invalid or expired ticket');
      }
      const { rows: userRows } = await systemPool.query(
        `SELECT ${SELF_COLUMNS}, password_hash FROM users WHERE id = $1`,
        [ticket.user_id],
      );
      const user = userRows[0];
      if (!user) throw unauthorized('Account no longer exists');

      if (ticket.purpose === 'reset') {
        if (!body.password) throw badRequest('Password is required');
        const hash = await hashPassword(body.password);
        await withUser(user.id, async (client) => {
          await client.query(
            'UPDATE users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $2',
            [hash, user.id],
          );
          await client.query(
            'UPDATE refresh_tokens SET is_revoked = true WHERE user_id = $1 AND is_revoked = false',
            [user.id],
          );
        });
        await systemPool.query('UPDATE auth_tickets SET is_used = true WHERE id = $1', [
          body.ticket,
        ]);

        const tokens = await issueSession(
          {
            id: user.id,
            email: user.email ?? '',
            role: user.role as Role,
            email_verified: user.email_verified ?? true,
          },
          'web',
        );
        setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);
        const { rows: selfRows } = await systemPool.query(
          `SELECT ${SELF_COLUMNS} FROM users WHERE id = $1`,
          [user.id],
        );
        return reply.send({
          user: serializeSelf(selfRows[0]),
          tokens,
          requiresEmailVerification: !user.email_verified,
        });
      }

      if (user.password_hash) {
        if (!body.password) {
          throw badRequest('Password is required');
        }
        const ok = await verifyPassword(body.password, user.password_hash);
        if (!ok) throw unauthorized('Invalid email or password');
      }

      if (body.password && !user.password_hash) {
        const hash = await hashPassword(body.password);
        await systemPool.query(
          'UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2',
          [hash, user.id],
        );
      }

      await systemPool.query('UPDATE auth_tickets SET is_used = true WHERE id = $1', [body.ticket]);

      const tokens = await issueSession(
        {
          id: user.id,
          email: user.email ?? '',
          role: user.role as Role,
          email_verified: user.email_verified ?? true,
        },
        'web',
      );
      setRefreshCookie(reply, tokens.refreshToken, tokens.refreshTokenExpiresAt);

      return reply.send({
        user: serializeSelf(user),
        tokens,
        requiresEmailVerification: !user.email_verified,
      });
    },
  );
}
