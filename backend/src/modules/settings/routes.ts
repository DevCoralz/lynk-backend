import type { FastifyInstance } from 'fastify';
import {
  channelIdParamSchema,
  channelSettingsBodySchema,
  chatSettingsBodySchema,
  conversationIdParamSchema,
  userSettingsBodySchema,
} from './schemas.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, forbidden, notFound } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';

export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  // ---- user settings
  app.get('/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const { rows } = await withUser(user_id, (client) =>
      client.query('SELECT * FROM user_settings WHERE user_id=$1', [user_id]),
    );
    if (!rows[0]) {
      const { rows: created } = await withUser(user_id, (client) =>
        client.query('INSERT INTO user_settings (user_id) VALUES ($1) RETURNING *', [user_id]),
      );
      return reply.send({ settings: created[0] });
    }
    return reply.send({ settings: rows[0] });
  });

  app.patch('/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = userSettingsBodySchema.parse(request.body);
    // ensure row
    await withUser(user_id, (client) =>
      client.query('INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [
        user_id,
      ]),
    );
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.last_seen_visibility !== undefined) {
      vals.push(body.last_seen_visibility);
      sets.push(`last_seen_visibility=$${vals.length}`);
    }
    if (body.profile_photo_visibility !== undefined) {
      vals.push(body.profile_photo_visibility);
      sets.push(`profile_photo_visibility=$${vals.length}`);
    }
    if (body.status_visibility !== undefined) {
      vals.push(body.status_visibility);
      sets.push(`status_visibility=$${vals.length}`);
    }
    if (body.read_receipts !== undefined) {
      vals.push(body.read_receipts);
      sets.push(`read_receipts=$${vals.length}`);
    }
    if (body.group_add_permission !== undefined) {
      vals.push(body.group_add_permission);
      sets.push(`group_add_permission=$${vals.length}`);
    }
    if (body.message_permission !== undefined) {
      vals.push(body.message_permission);
      sets.push(`message_permission=$${vals.length}`);
    }
    if (!sets.length) throw badRequest('No fields');
    vals.push(user_id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE user_settings SET ${sets.join(',')}, updated_at=now() WHERE user_id=$${vals.length} RETURNING *`,
        vals,
      ),
    );
    return reply.send({ settings: rows[0] });
  });

  // ---- chat settings
  app.get('/chats/:conversation_id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: conv } = await systemPool.query('SELECT id FROM conversations WHERE id=$1', [
      params.conversation_id,
    ]);
    if (!conv[0]) throw notFound('Conversation not found');
    const { rowCount } = await systemPool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
      [params.conversation_id, user_id],
    );
    if (!rowCount) throw forbidden('You do not have access to this conversation');
    const { rows } = await withUser(user_id, (client) =>
      client.query('SELECT * FROM chat_settings WHERE user_id=$1 AND conversation_id=$2', [
        user_id,
        params.conversation_id,
      ]),
    );
    return reply.send({ settings: rows[0] ?? null });
  });

  app.patch('/chats/:conversation_id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: conv } = await systemPool.query('SELECT id FROM conversations WHERE id=$1', [
      params.conversation_id,
    ]);
    if (!conv[0]) throw notFound('Conversation not found');
    const { rowCount } = await systemPool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
      [params.conversation_id, user_id],
    );
    if (!rowCount) throw forbidden('You do not have access to this conversation');
    const body = chatSettingsBodySchema.parse(request.body);
    await withUser(user_id, (client) =>
      client.query(
        'INSERT INTO chat_settings (user_id, conversation_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [user_id, params.conversation_id],
      ),
    );
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.muted_until !== undefined) {
      vals.push(body.muted_until);
      sets.push(`muted_until=$${vals.length}`);
    }
    if (body.pinned !== undefined) {
      vals.push(body.pinned);
      sets.push(`pinned=$${vals.length}`);
    }
    if (body.archived !== undefined) {
      vals.push(body.archived);
      sets.push(`archived=$${vals.length}`);
    }
    if (body.wallpaper !== undefined) {
      vals.push(body.wallpaper);
      sets.push(`wallpaper=$${vals.length}`);
    }
    if (!sets.length) throw badRequest('No fields');
    vals.push(user_id);
    vals.push(params.conversation_id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE chat_settings SET ${sets.join(',')}, updated_at=now() WHERE user_id=$${vals.length - 1} AND conversation_id=$${vals.length} RETURNING *`,
        vals,
      ),
    );
    return reply.send({ settings: rows[0] });
  });

  // ---- channel settings
  app.get('/channels/:id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = channelIdParamSchema.parse(request.params);
    const { rows: ch } = await systemPool.query('SELECT is_public FROM channels WHERE id=$1', [
      params.id,
    ]);
    if (!ch[0]) throw notFound('Channel not found');
    if (!ch[0].is_public) {
      const { rows: f } = await systemPool.query(
        'SELECT 1 FROM channel_followers WHERE channel_id=$1 AND user_id=$2',
        [params.id, user_id],
      );
      if (!f[0]) throw forbidden('You do not have access to this channel');
    }
    const { rows } = await withUser(user_id, (client) =>
      client.query('SELECT * FROM channel_settings WHERE user_id=$1 AND channel_id=$2', [
        user_id,
        params.id,
      ]),
    );
    return reply.send({ settings: rows[0] ?? null });
  });

  app.patch('/channels/:id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = channelIdParamSchema.parse(request.params);
    const { rows: ch } = await systemPool.query('SELECT is_public FROM channels WHERE id=$1', [
      params.id,
    ]);
    if (!ch[0]) throw notFound('Channel not found');
    if (!ch[0].is_public) {
      const { rows: f } = await systemPool.query(
        'SELECT 1 FROM channel_followers WHERE channel_id=$1 AND user_id=$2',
        [params.id, user_id],
      );
      if (!f[0]) throw forbidden('You do not have access to this channel');
    }
    const body = channelSettingsBodySchema.parse(request.body);
    await withUser(user_id, (client) =>
      client.query(
        'INSERT INTO channel_settings (user_id, channel_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [user_id, params.id],
      ),
    );
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.muted_until !== undefined) {
      vals.push(body.muted_until);
      sets.push(`muted_until=$${vals.length}`);
    }
    if (sets.length) {
      vals.push(user_id);
      vals.push(params.id);
      await withUser(user_id, (client) =>
        client.query(
          `UPDATE channel_settings SET ${sets.join(',')}, updated_at=now() WHERE user_id=$${vals.length - 1} AND channel_id=$${vals.length} RETURNING *`,
          vals,
        ),
      );
    }
    if (body.comments_enabled !== undefined) {
      const { rows: perm } = await systemPool.query(
        'SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2',
        [params.id, user_id],
      );
      if (!perm[0] || !['owner', 'admin'].includes(perm[0].role)) throw forbidden();
      await systemPool.query(
        'UPDATE channels SET comments_enabled=$2, updated_at=now() WHERE id=$1',
        [params.id, body.comments_enabled],
      );
    }
    if (body.reactions_enabled !== undefined) {
      const { rows: perm } = await systemPool.query(
        'SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2',
        [params.id, user_id],
      );
      if (!perm[0] || !['owner', 'admin'].includes(perm[0].role)) throw forbidden();
      await systemPool.query(
        'UPDATE channels SET reactions_enabled=$2, updated_at=now() WHERE id=$1',
        [params.id, body.reactions_enabled],
      );
    }
    if (body.allowed_reactions !== undefined) {
      const { rows: perm } = await systemPool.query(
        'SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2',
        [params.id, user_id],
      );
      if (!perm[0] || !['owner', 'admin'].includes(perm[0].role)) throw forbidden();
      await systemPool.query(
        'UPDATE channels SET allowed_reactions=$2, updated_at=now() WHERE id=$1',
        [params.id, body.allowed_reactions],
      );
    }
    if (
      body.muted_until === undefined &&
      body.comments_enabled === undefined &&
      body.reactions_enabled === undefined &&
      body.allowed_reactions === undefined
    )
      throw badRequest('No fields');
    const { rows } = await systemPool.query(
      'SELECT * FROM channel_settings WHERE user_id=$1 AND channel_id=$2',
      [user_id, params.id],
    );
    return reply.send({ settings: rows[0] ?? null });
  });
}
