import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../shared/config.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, conflict, unauthorized } from '../../shared/lib/errors.js';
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
import { sendPasswordReset, sendVerificationCode } from '../../services/mailer.js';

const deviceInfoSchema = z.enum(['web', 'ios', 'android', 'desktop', 'other']).default('web');

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters'); // bcrypt's limit

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
  password: passwordSchema,
  deviceInfo: deviceInfoSchema.optional(),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
  password: z.string().min(1, 'Password is required').max(72),
  deviceInfo: deviceInfoSchema.optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10).optional(),
  deviceInfo: deviceInfoSchema.optional(),
});

const logoutSchema = z.object({
  refreshToken: z.string().min(10).optional(),
});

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

function setRefreshCookie(reply: { header: (k: string, v: string) => unknown }, token: string, expiresAt: string) {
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

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
});

const resetPasswordSchema = z.object({
  token: z.string().min(10, 'token is required'),
  password: passwordSchema,
});

const verifyEmailSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
  code: z.string().trim().regex(/^\d{6}$/, 'Code must be 6 digits'),
});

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
        `SELECT ${SELF_COLUMNS}, password_hash
         FROM users WHERE lower(email) = $1`,
        [body.email],
      );
      const row = rows[0];

      // Same response for unknown email and wrong password, so accounts can't be enumerated.
      if (!row || !(await verifyPassword(body.password, row.password_hash))) {
        throw unauthorized('Invalid email or password');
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
      await systemPool.query(
        'UPDATE refresh_tokens SET is_revoked = true WHERE token_hash = $1',
        [sha256(refreshToken)],
      );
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

      const { rows } = await systemPool.query(
        'SELECT id FROM users WHERE lower(email) = $1',
        [body.email],
      );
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

        await sendPasswordReset(body.email, token);
      }

      // Always the same answer: never reveal whether an email is registered.
      return reply.send({
        message: 'If an account exists for that email, a reset link has been sent.',
      });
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
        await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [
          passwordHash,
          reset.user_id,
        ]);
        // A password reset signs the account out everywhere.
        await client.query(
          'UPDATE refresh_tokens SET is_revoked = true WHERE user_id = $1 AND is_revoked = false',
          [reset.user_id],
        );
      });

      return reply.send({ message: 'Password updated. Please log in again.' });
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
        [body.email],
      );
      const user = rows[0];

      if (user && !user.email_verified) {
        await sendNewVerificationCode(user.id, body.email);
      }

      return reply.send({ message: 'If that account needs verification, a code has been sent.' });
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
}
