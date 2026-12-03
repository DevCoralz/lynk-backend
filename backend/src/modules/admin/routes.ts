import type { FastifyInstance } from 'fastify';
import { listQuerySchema } from './schemas.js';
import { systemPool } from '../../shared/db/pool.js';
import { SELF_COLUMNS, serializeSelf } from '../../shared/lib/user.js';
import { authMiddleware, requireRole } from '../../shared/middleware/auth.js';

/** Phase 1 admin surface: gives `requireRole` a real 403 path. */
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
