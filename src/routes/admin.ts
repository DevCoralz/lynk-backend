import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { systemPool } from '../db/pool.js';
import { SELF_COLUMNS, serializeSelf } from '../lib/user.js';
import { authMiddleware, requireRole } from '../middleware/auth.js';

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Exists so `requireRole` has a real surface: it is the only Phase 1 endpoint
 * with a 403 path that a normal user can hit.
 */
export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireRole('admin'));

  app.get('/admin/users', async (request, reply) => {
    const query = listQuerySchema.parse(request.query);

    const { rows } = await systemPool.query(
      `SELECT ${SELF_COLUMNS} FROM users ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [query.limit, query.offset],
    );

    return reply.send({
      users: rows.map(serializeSelf),
      pagination: { limit: query.limit, offset: query.offset },
    });
  });
}
