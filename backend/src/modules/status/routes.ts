import type { FastifyInstance } from 'fastify';
import { createStatusBodySchema, reactBodySchema, statusIdParamSchema } from './schemas.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, forbidden, notFound } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import { isBlockedEither, isContact } from '../../shared/visibility.js';

/** Whether `userId` may view `status` (author always may). */
async function canView(
  status: {
    author_id: string;
    expires_at: string | Date;
    audience: string;
    audience_ids: string[] | null;
  },
  userId: string,
): Promise<boolean> {
  if (status.author_id === userId) return true;
  if (await isBlockedEither(userId, status.author_id)) return false;
  if (new Date(status.expires_at).getTime() <= Date.now()) return false;
  const ids = status.audience_ids ?? [];
  if (status.audience === 'contacts') return await isContact(status.author_id, userId);
  if (status.audience === 'contacts_except') return !ids.includes(userId);
  if (status.audience === 'selected') return ids.includes(userId);
  return false;
}

export async function statusRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/status', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = createStatusBodySchema.parse(request.body);
    if (body.type === 'text' && !body.text) throw badRequest('text is required for text status');
    if (body.type !== 'text' && !body.media_id) throw badRequest('media_id is required');

    const expiresAt = new Date(Date.now() + body.expires_in_hours * 3600_000).toISOString();
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO status_updates (author_id, type, text, media_id, bg_color, audience, audience_ids, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          user_id,
          body.type,
          body.text ?? null,
          body.media_id ?? null,
          body.bg_color ?? null,
          body.audience,
          body.audience_ids,
          expiresAt,
        ],
      ),
    );
    return reply.status(201).send({ status: rows[0] });
  });

  app.get('/status/me', async (request, reply) => {
    const { user_id } = currentUser(request);
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `SELECT * FROM status_updates WHERE author_id = $1 AND expires_at > now() ORDER BY created_at DESC`,
        [user_id],
      ),
    );
    return reply.send({ statuses: rows });
  });

  app.get('/status', async (request, reply) => {
    const { user_id } = currentUser(request);
    const { rows } = await systemPool.query(
      `SELECT s.*, u.username, u.name, u.profile_pic
       FROM status_updates s JOIN users u ON u.id = s.author_id
       WHERE s.expires_at > now() AND s.author_id <> $1
         AND NOT EXISTS (
               SELECT 1 FROM blocks b
               WHERE (b.blocker_id = s.author_id AND b.blocked_id = $1)
                  OR (b.blocker_id = $1 AND b.blocked_id = s.author_id)
             )
         AND (
               (s.audience = 'contacts' AND EXISTS (
                 SELECT 1 FROM contacts c WHERE c.owner_id = s.author_id AND c.contact_user_id = $1
               ))
            OR (s.audience = 'contacts_except' AND NOT ($1 = ANY(s.audience_ids)))
            OR (s.audience = 'selected' AND $1 = ANY(s.audience_ids))
         )
       ORDER BY s.created_at DESC LIMIT 100`,
      [user_id],
    );
    return reply.send({ statuses: rows });
  });

  async function loadStatus(id: string) {
    const { rows } = await systemPool.query(
      `SELECT s.*, u.username, u.name, u.profile_pic FROM status_updates s JOIN users u ON u.id = s.author_id
       WHERE s.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Status not found');
    const status = rows[0];
    if (new Date(status.expires_at).getTime() <= Date.now()) throw notFound('Status not found');
    return status;
  }

  app.get('/status/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = statusIdParamSchema.parse(request.params);
    const status = await loadStatus(params.id);
    if (!(await canView(status, user_id))) throw forbidden('You do not have access to this status');
    return reply.send({ status });
  });

  app.post('/status/:id/view', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = statusIdParamSchema.parse(request.params);
    const status = await loadStatus(params.id);
    if (!(await canView(status, user_id))) throw forbidden('You do not have access to this status');
    await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO status_views (status_id, viewer_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [params.id, user_id],
      ),
    );
    return reply.status(204).send();
  });

  app.post('/status/:id/react', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = statusIdParamSchema.parse(request.params);
    const body = reactBodySchema.parse(request.body);
    const status = await loadStatus(params.id);
    if (!(await canView(status, user_id))) throw forbidden('You do not have access to this status');
    await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO status_reactions (status_id, user_id, emoji) VALUES ($1,$2,$3)
         ON CONFLICT (status_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`,
        [params.id, user_id, body.emoji],
      ),
    );
    return reply.status(204).send();
  });

  app.delete('/status/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = statusIdParamSchema.parse(request.params);
    const { rowCount } = await withUser(user_id, (client) =>
      client.query('DELETE FROM status_updates WHERE id = $1 AND author_id = $2', [
        params.id,
        user_id,
      ]),
    );
    if (!rowCount) throw notFound('Status not found');
    return reply.status(204).send();
  });
}
