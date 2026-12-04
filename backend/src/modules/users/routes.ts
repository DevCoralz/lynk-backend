import type { FastifyInstance } from 'fastify';
import {
  searchUsersQuerySchema,
  setupSchema,
  updateMeSchema,
  userIdParamSchema,
  usernameBodySchema,
  usernameParamSchema,
} from './schemas.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { HttpError, conflict, notFound } from '../../shared/lib/errors.js';
import { ERROR_CODES } from '../../shared/error-codes.js';
import {
  PUBLIC_COLUMNS,
  SEARCH_COLUMNS,
  SELF_COLUMNS,
  serializePublic,
  serializeSelf,
} from '../../shared/lib/user.js';
import { isUsernameTakenError } from '../../shared/lib/username.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import { isOnline } from '../../shared/realtime/presence.js';
import { canSeeProfilePhoto, canSeeLastSeen } from '../../shared/visibility.js';
import { enforceLimit, searchLimiter, usernameCheckLimiter } from '../../shared/rate-limit.js';

const USERNAME_CHANGE_COOLDOWN_DAYS = 30;

/** Escapes LIKE wildcards so a query of "%" matches a literal percent sign. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

async function usernameTaken(username: string, exceptUserId: string): Promise<boolean> {
  const { rowCount } = await systemPool.query(
    'SELECT 1 FROM users WHERE lower(username) = $1 AND id <> $2',
    [username, exceptUserId],
  );
  return Boolean(rowCount);
}

export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);

  // ------------------------------------------------------------- users/me
  app.get('/users/me', async (request, reply) => {
    const { user_id } = currentUser(request);

    const { rows } = await withUser(user_id, (client) =>
      client.query(`SELECT ${SELF_COLUMNS} FROM users WHERE id = $1`, [user_id]),
    );
    if (!rows[0]) {
      throw notFound('User not found');
    }

    return reply.send({ user: serializeSelf(rows[0]) });
  });

  app.patch('/users/me', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = updateMeSchema.parse(request.body);

    const sets: string[] = [];
    const values: unknown[] = [];

    if (body.name !== undefined) {
      values.push(body.name);
      sets.push(`name = $${values.length}`);
    }
    if (body.bio !== undefined) {
      values.push(body.bio);
      sets.push(`bio = $${values.length}`);
    }
    if (body.profilePic !== undefined) {
      values.push(body.profilePic);
      sets.push(`profile_pic = $${values.length}`);
    }
    if (body.dateOfBirth !== undefined) {
      values.push(body.dateOfBirth);
      sets.push(`date_of_birth = $${values.length}`);
    }

    values.push(user_id);

    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE users SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING ${SELF_COLUMNS}`,
        values,
      ),
    );
    if (!rows[0]) {
      throw notFound('User not found');
    }

    return reply.send({ user: serializeSelf(rows[0]) });
  });

  app.delete('/users/me', async (request, reply) => {
    const { user_id } = currentUser(request);

    // Refresh tokens, verification codes, conversations and messages cascade with the row.
    const { rowCount } = await withUser(user_id, (client) =>
      client.query('DELETE FROM users WHERE id = $1', [user_id]),
    );
    if (!rowCount) {
      throw notFound('User not found');
    }

    return reply.status(204).send();
  });

  // -------------------------------------------------------- profile setup
  // The only write an account can make before chat unlocks. Runs once.
  app.patch('/users/me/setup', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = setupSchema.parse(request.body);

    const { rows: current } = await withUser(user_id, (client) =>
      client.query('SELECT profile_setup_completed FROM users WHERE id = $1', [user_id]),
    );
    if (!current[0]) {
      throw notFound('User not found');
    }
    if (current[0].profile_setup_completed) {
      throw conflict('Profile setup is already complete');
    }

    if (await usernameTaken(body.username, user_id)) {
      throw conflict('That username is already taken');
    }

    try {
      const { rows } = await withUser(user_id, (client) =>
        client.query(
          `UPDATE users
           SET username = $2, name = $3, date_of_birth = $4, bio = $5,
               profile_pic = $6, profile_setup_completed = true
           WHERE id = $1
           RETURNING ${SELF_COLUMNS}`,
          [
            user_id,
            body.username,
            body.name,
            body.dateOfBirth,
            body.bio ?? null,
            body.profilePic ?? null,
          ],
        ),
      );

      return reply.send({ user: serializeSelf(rows[0]) });
    } catch (error) {
      // Two devices can race the pre-check; the unique index settles it.
      if (isUsernameTakenError(error)) {
        throw conflict('That username is already taken');
      }
      throw error;
    }
  });

  // ------------------------------------------------------- skip profile setup
  app.post('/users/me/skip-setup', { preHandler: authMiddleware }, async (request, reply) => {
    const { user_id } = currentUser(request);
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE users SET profile_setup_completed = true, updated_at = now()
         WHERE id = $1 RETURNING ${SELF_COLUMNS}`,
        [user_id],
      ),
    );
    if (!rows[0]) throw notFound('User not found');
    return reply.send({ user: serializeSelf(rows[0]) });
  });

  app.post('/users/me/check-username', async (request, reply) => {
    const { user_id } = currentUser(request);
    enforceLimit(usernameCheckLimiter, user_id, 'Too many username checks. Try again shortly.');
    const body = usernameBodySchema.parse(request.body);

    return reply.send({
      username: body.username,
      available: !(await usernameTaken(body.username, user_id)),
    });
  });

  app.post('/users/me/change-username', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = usernameBodySchema.parse(request.body);

    const { rows } = await withUser(user_id, (client) =>
      client.query('SELECT username, username_changed_at FROM users WHERE id = $1', [user_id]),
    );
    const row = rows[0];
    if (!row) {
      throw notFound('User not found');
    }

    // Same name again is not a change, so it does not burn the cooldown.
    if (row.username === body.username) {
      const { rows: unchanged } = await withUser(user_id, (client) =>
        client.query(`SELECT ${SELF_COLUMNS} FROM users WHERE id = $1`, [user_id]),
      );
      return reply.send({ user: serializeSelf(unchanged[0]) });
    }

    if (row.username_changed_at) {
      const nextAllowed = new Date(
        new Date(row.username_changed_at).getTime() + USERNAME_CHANGE_COOLDOWN_DAYS * 86_400_000,
      );
      if (nextAllowed.getTime() > Date.now()) {
        throw new HttpError(
          429,
          ERROR_CODES.USERNAME_CHANGE_COOLDOWN,
          `Usernames can change once every ${USERNAME_CHANGE_COOLDOWN_DAYS} days`,
          { nextAllowedAt: nextAllowed.toISOString() },
        );
      }
    }

    if (await usernameTaken(body.username, user_id)) {
      throw conflict('That username is already taken');
    }

    try {
      const { rows: updated } = await withUser(user_id, (client) =>
        client.query(
          `UPDATE users SET username = $2, username_changed_at = now()
           WHERE id = $1 RETURNING ${SELF_COLUMNS}`,
          [user_id, body.username],
        ),
      );
      return reply.send({ user: serializeSelf(updated[0]) });
    } catch (error) {
      if (isUsernameTakenError(error)) {
        throw conflict('That username is already taken');
      }
      throw error;
    }
  });

  // ------------------------------------------------------------ discovery
  app.get('/users/search', { preHandler: requireProfileSetup }, async (request, reply) => {
    const { user_id } = currentUser(request);
    enforceLimit(searchLimiter, user_id, 'Too many searches. Try again shortly.');

    const query = searchUsersQuerySchema.parse(request.query);

    const pattern = `%${escapeLike(query.q)}%`;

    const { rows } = await systemPool.query(
      `SELECT ${SEARCH_COLUMNS},
              EXISTS (
                SELECT 1 FROM blocks b
                WHERE (b.blocker_id = $1 AND b.blocked_id = users.id)
                   OR (b.blocker_id = users.id AND b.blocked_id = $1)
              ) AS blocked
       FROM users
       WHERE id <> $1
         AND profile_setup_completed = true
         AND (username ILIKE $2 OR lower(email) = lower($3))
       ORDER BY (lower(username) = lower($3)) DESC, username ASC
       LIMIT 20`,
      [user_id, pattern, query.q],
    );

    return reply.send({
      query: query.q,
      results: rows.map((row) => ({ ...serializePublic(row), blocked: Boolean(row.blocked) })),
    });
  });

  app.get(
    '/users/username/:username',
    { preHandler: requireProfileSetup },
    async (request, reply) => {
      const params = usernameParamSchema.parse(request.params);

      const { rows } = await systemPool.query(
        `SELECT ${PUBLIC_COLUMNS} FROM users
       WHERE lower(username) = $1 AND profile_setup_completed = true`,
        [params.username],
      );
      if (!rows[0]) {
        throw notFound('User not found');
      }

      return reply.send({ user: serializePublic(rows[0], isOnline(rows[0].id)) });
    },
  );

  // -------------------------------------------------------- public profile
  // Cross-user read: RLS is own-row only, so this uses the owner pool with an
  // explicit column allow-list (no email, hash, date of birth or verification state).
  app.get('/users/:id', async (request, reply) => {
    const params = userIdParamSchema.parse(request.params);
    const { user_id: viewer } = currentUser(request);

    const { rows } = await systemPool.query(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = $1`, [
      params.id,
    ]);
    if (!rows[0]) {
      throw notFound('User not found');
    }
    const target = rows[0];

    if (viewer !== params.id) {
      const { rows: sRows } = await systemPool.query(
        'SELECT profile_photo_visibility, last_seen_visibility FROM user_settings WHERE user_id = $1',
        [params.id],
      );
      const settings = sRows[0] ?? {
        profile_photo_visibility: 'everyone',
        last_seen_visibility: 'everyone',
      };
      const [seePhoto, seeLast] = await Promise.all([
        canSeeProfilePhoto(viewer, params.id, settings.profile_photo_visibility),
        canSeeLastSeen(viewer, params.id, settings.last_seen_visibility),
      ]);
      if (!seePhoto) target.profile_pic = null;
      if (!seeLast) target.last_seen_at = null;
    }

    return reply.send({ user: serializePublic(target, isOnline(target.id)) });
  });
}
