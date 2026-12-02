import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { systemPool, withUser } from '../db/pool.js';
import { notFound } from '../lib/errors.js';
import { PUBLIC_COLUMNS, SELF_COLUMNS, serializePublic, serializeSelf } from '../lib/user.js';
import { authMiddleware, currentUser } from '../middleware/auth.js';

const idSchema = z.string().uuid('Not a valid user id');

const updateMeSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    bio: z.string().trim().max(500).nullable().optional(),
    profilePic: z.string().trim().url().max(2048).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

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

    // Refresh tokens, verification codes and reset tokens cascade with the row.
    const { rowCount } = await withUser(user_id, (client) =>
      client.query('DELETE FROM users WHERE id = $1', [user_id]),
    );
    if (!rowCount) {
      throw notFound('User not found');
    }

    return reply.status(204).send();
  });

  // -------------------------------------------------------- public profile
  // Reads other people's public columns only. This is the one deliberate
  // exception to "own rows only": RLS is row-level, so a cross-user profile
  // lookup runs on the owner connection with an explicit column allow-list
  // (no email, no hash, no verification state).
  app.get('/users/:id', async (request, reply) => {
    const params = z.object({ id: idSchema }).parse(request.params);

    const { rows } = await systemPool.query(
      `SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = $1`,
      [params.id],
    );
    if (!rows[0]) {
      throw notFound('User not found');
    }

    return reply.send({ user: serializePublic(rows[0]) });
  });
}
