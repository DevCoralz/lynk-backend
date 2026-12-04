import type { FastifyInstance } from 'fastify';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, notFound } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import { userIdBodySchema, userIdParamSchema } from './schemas.js';

export async function contactsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  // ---- contacts list
  app.get('/contacts', async (request, reply) => {
    const { user_id } = currentUser(request);
    const { rows } = await systemPool.query(
      `SELECT c.contact_user_id, c.created_at, u.username, u.name, u.profile_pic
       FROM contacts c JOIN users u ON u.id = c.contact_user_id
       WHERE c.owner_id = $1 ORDER BY c.created_at DESC`,
      [user_id],
    );
    return reply.send({ contacts: rows });
  });

  app.post('/contacts', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = userIdBodySchema.parse(request.body);
    if (body.user_id === user_id) throw badRequest('Cannot add yourself');
    const { rowCount: exists } = await systemPool.query(
      'SELECT 1 FROM users WHERE id = $1 AND profile_setup_completed = true',
      [body.user_id],
    );
    if (!exists) throw notFound('User not found');
    await withUser(user_id, (client) =>
      client.query(
        'INSERT INTO contacts (owner_id, contact_user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [user_id, body.user_id],
      ),
    );
    return reply.status(201).send({ ok: true });
  });

  app.delete('/contacts/:user_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = userIdParamSchema.parse(request.params);
    const { rowCount } = await withUser(user_id, (client) =>
      client.query('DELETE FROM contacts WHERE owner_id=$1 AND contact_user_id=$2', [
        user_id,
        params.user_id,
      ]),
    );
    if (!rowCount) throw notFound('Contact not found');
    return reply.status(204).send();
  });

  // ---- blocks
  app.get('/blocks', async (request, reply) => {
    const { user_id } = currentUser(request);
    const { rows } = await systemPool.query(
      `SELECT b.blocked_id, b.created_at, u.username, u.name
       FROM blocks b JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1 ORDER BY b.created_at DESC`,
      [user_id],
    );
    return reply.send({ blocks: rows });
  });

  app.post('/blocks', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = userIdBodySchema.parse(request.body);
    if (body.user_id === user_id) throw badRequest('Cannot block yourself');
    const { rowCount: exists } = await systemPool.query(
      'SELECT 1 FROM users WHERE id = $1 AND profile_setup_completed = true',
      [body.user_id],
    );
    if (!exists) throw notFound('User not found');
    await withUser(user_id, (client) =>
      client.query(
        'INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [user_id, body.user_id],
      ),
    );
    return reply.status(201).send({ ok: true });
  });

  app.delete('/blocks/:user_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = userIdParamSchema.parse(request.params);
    const { rowCount } = await withUser(user_id, (client) =>
      client.query('DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2', [
        user_id,
        params.user_id,
      ]),
    );
    if (!rowCount) throw notFound('Block not found');
    return reply.status(204).send();
  });
}
