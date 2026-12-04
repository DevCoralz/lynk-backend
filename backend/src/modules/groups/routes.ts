import type { FastifyInstance } from 'fastify';
import {
  addMemberBodySchema,
  avatarBodySchema,
  codeParamSchema,
  conversationAndRequestParamSchema,
  conversationAndUserParamSchema,
  conversationIdParamSchema,
  createGroupBodySchema,
  groupSettingsBodySchema,
  roleBodySchema,
  transferOwnershipBodySchema,
  updateGroupBodySchema,
} from './schemas.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, forbidden, notFound, conflict, HttpError } from '../../shared/lib/errors.js';
import { ERROR_CODES } from '../../shared/error-codes.js';
import { canAddToGroup } from '../../shared/visibility.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';

export async function groupRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/groups', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = createGroupBodySchema.parse(request.body);

    const client = await systemPool.connect();
    let conversationId = '';
    try {
      await client.query('BEGIN');
      const conv = await client.query(
        `INSERT INTO conversations (type, created_by) VALUES ('group', $1) RETURNING id`,
        [user_id],
      );
      conversationId = conv.rows[0].id;
      await client.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,'owner')`,
        [conversationId, user_id],
      );
      for (const mid of body.member_ids) {
        if (mid === user_id) continue;
        await client.query(
          `INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING`,
          [conversationId, mid],
        );
      }
      await client.query(
        `INSERT INTO groups (conversation_id, name, description, owner_id, is_public) VALUES ($1,$2,$3,$4,$5)`,
        [conversationId, body.name, body.description ?? null, user_id, body.is_public],
      );
      await client.query(
        `INSERT INTO group_settings (conversation_id) VALUES ($1) ON CONFLICT DO NOTHING`,
        [conversationId],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    return reply.status(201).send({ conversation_id: conversationId });
  });

  app.get('/groups/:conversation_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id, is_public FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    if (!g[0].is_public) await assertMember(user_id, params.conversation_id);
    const { rows } = await systemPool.query(
      `SELECT g.*, (SELECT count(*)::int FROM conversation_participants p WHERE p.conversation_id=g.conversation_id) AS member_count
       FROM groups g WHERE g.conversation_id=$1`,
      [params.conversation_id],
    );
    return reply.send({ group: rows[0] });
  });

  app.patch('/groups/:conversation_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    const body = updateGroupBodySchema.parse(request.body);
    const { rows: sRows } = await systemPool.query(
      'SELECT who_can_edit_info FROM group_settings WHERE conversation_id=$1',
      [params.conversation_id],
    );
    const whoCanEdit = sRows[0]?.who_can_edit_info ?? 'admins';
    if (whoCanEdit === 'admins') await assertAdmin(user_id, params.conversation_id);
    else await assertMember(user_id, params.conversation_id);
    if (body.is_public !== undefined) {
      const { rows: perm } = await systemPool.query(
        'SELECT role FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
        [params.conversation_id, user_id],
      );
      if (!perm[0] || !['owner', 'admin'].includes(perm[0].role)) throw forbidden();
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.name !== undefined) {
      vals.push(body.name);
      sets.push(`name=$${vals.length}`);
    }
    if (body.description !== undefined) {
      vals.push(body.description);
      sets.push(`description=$${vals.length}`);
    }
    if (body.is_public !== undefined) {
      vals.push(body.is_public);
      sets.push(`is_public=$${vals.length}`);
    }
    if (!sets.length) throw badRequest('No fields');
    vals.push(params.conversation_id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE groups SET ${sets.join(',')}, updated_at=now() WHERE conversation_id=$${vals.length} RETURNING *`,
        vals,
      ),
    );
    return reply.send({ group: rows[0] });
  });

  app.post('/groups/:conversation_id/members', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const body = addMemberBodySchema.parse(request.body);
    // privacy + block check (silent as NOT_ALLOWED)
    const { rows: tSettings } = await systemPool.query(
      'SELECT group_add_permission FROM user_settings WHERE user_id = $1',
      [body.user_id],
    );
    const gSetting = (tSettings[0]?.group_add_permission as string) ?? 'everyone';
    const allowed = await canAddToGroup(user_id, body.user_id, gSetting as any);
    if (!allowed) throw new HttpError(403, ERROR_CODES.NOT_ALLOWED, 'Not allowed');
    try {
      await withUser(user_id, (client) =>
        client.query(
          `INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,$3)`,
          [params.conversation_id, body.user_id, body.role],
        ),
      );
    } catch {
      throw conflict('Already a member');
    }
    return reply.status(201).send({ ok: true });
  });

  app.delete('/groups/:conversation_id/members/:user_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationAndUserParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT owner_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    if (g[0].owner_id === params.user_id) throw forbidden('Cannot remove the group owner');
    await assertAdmin(user_id, params.conversation_id);
    if (params.user_id === user_id) throw badRequest('Cannot remove yourself; leave instead');
    await withUser(user_id, (client) =>
      client.query(
        'DELETE FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
        [params.conversation_id, params.user_id],
      ),
    );
    return reply.status(204).send();
  });

  app.patch('/groups/:conversation_id/members/:user_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationAndUserParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT owner_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    if (g[0].owner_id === params.user_id) throw forbidden('Cannot change the owner role');
    await assertAdmin(user_id, params.conversation_id);
    const body = roleBodySchema.parse(request.body);
    await withUser(user_id, (client) =>
      client.query(
        `UPDATE conversation_participants SET role=$3 WHERE conversation_id=$1 AND user_id=$2`,
        [params.conversation_id, params.user_id, body.role],
      ),
    );
    return reply.send({ ok: true });
  });

  app.get('/groups/:conversation_id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    await assertMember(user_id, params.conversation_id);
    const { rows } = await systemPool.query(
      'SELECT * FROM group_settings WHERE conversation_id=$1',
      [params.conversation_id],
    );
    return reply.send({ settings: rows[0] ?? null });
  });

  app.patch('/groups/:conversation_id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const body = groupSettingsBodySchema.parse(request.body);
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.who_can_send !== undefined) {
      vals.push(body.who_can_send);
      sets.push(`who_can_send=$${vals.length}`);
    }
    if (body.who_can_add !== undefined) {
      vals.push(body.who_can_add);
      sets.push(`who_can_add=$${vals.length}`);
    }
    if (body.who_can_edit_info !== undefined) {
      vals.push(body.who_can_edit_info);
      sets.push(`who_can_edit_info=$${vals.length}`);
    }
    if (body.slow_mode_seconds !== undefined) {
      vals.push(body.slow_mode_seconds);
      sets.push(`slow_mode_seconds=$${vals.length}`);
    }
    if (body.reactions_enabled !== undefined) {
      vals.push(body.reactions_enabled);
      sets.push(`reactions_enabled=$${vals.length}`);
    }
    if (body.allowed_reactions !== undefined) {
      vals.push(body.allowed_reactions);
      sets.push(`allowed_reactions=$${vals.length}`);
    }
    if (!sets.length) throw badRequest('No fields');
    vals.push(params.conversation_id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE group_settings SET ${sets.join(',')}, updated_at=now() WHERE conversation_id=$${vals.length} RETURNING *`,
        vals,
      ),
    );
    return reply.send({ settings: rows[0] });
  });

  // ---- leave group
  app.post('/groups/:conversation_id/leave', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT owner_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    if (g[0].owner_id === user_id) throw badRequest('Owner must transfer ownership before leaving');
    await withUser(user_id, (client) =>
      client.query(
        'DELETE FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
        [params.conversation_id, user_id],
      ),
    );
    return reply.status(204).send();
  });

  // ---- transfer ownership
  app.post('/groups/:conversation_id/transfer-ownership', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const body = transferOwnershipBodySchema.parse(request.body);
    const { rows: g } = await systemPool.query(
      'SELECT owner_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    if (g[0].owner_id !== user_id) throw forbidden('Only owner can transfer ownership');
    // ensure target is member
    const { rowCount } = await systemPool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
      [params.conversation_id, body.user_id],
    );
    if (!rowCount) throw badRequest('Target must be a member');
    await systemPool.query(
      'UPDATE groups SET owner_id=$2, updated_at=now() WHERE conversation_id=$1',
      [params.conversation_id, body.user_id],
    );
    await withUser(user_id, (client) =>
      client.query(
        `UPDATE conversation_participants SET role='admin' WHERE conversation_id=$1 AND user_id=$2`,
        [params.conversation_id, user_id],
      ),
    );
    await withUser(body.user_id, (client) =>
      client.query(
        `UPDATE conversation_participants SET role='owner' WHERE conversation_id=$1 AND user_id=$2`,
        [params.conversation_id, body.user_id],
      ),
    );
    return reply.send({ ok: true });
  });

  // ---- avatar
  app.patch('/groups/:conversation_id/avatar', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    const { rows: sRows } = await systemPool.query(
      'SELECT who_can_edit_info FROM group_settings WHERE conversation_id=$1',
      [params.conversation_id],
    );
    const whoCanEdit = sRows[0]?.who_can_edit_info ?? 'admins';
    if (whoCanEdit === 'admins') await assertAdmin(user_id, params.conversation_id);
    else await assertMember(user_id, params.conversation_id);
    const body = avatarBodySchema.parse(request.body);
    await withUser(user_id, (client) =>
      client.query(
        'UPDATE groups SET avatar_media_id=$2, updated_at=now() WHERE conversation_id=$1',
        [params.conversation_id, body.media_id],
      ),
    );
    return reply.send({ ok: true });
  });

  // ---- invite link
  app.post('/groups/:conversation_id/invite-link', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const code = Math.random().toString(36).slice(2, 10);
    await systemPool.query(
      'UPDATE groups SET invite_code=$2, updated_at=now() WHERE conversation_id=$1',
      [params.conversation_id, code],
    );
    return reply.send({ code, url: `lynk.app/join/${code}` });
  });

  app.delete('/groups/:conversation_id/invite-link', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    await systemPool.query(
      'UPDATE groups SET invite_code=NULL, updated_at=now() WHERE conversation_id=$1',
      [params.conversation_id],
    );
    return reply.status(204).send();
  });

  // ---- join preview/join by code (public preview no auth details)
  app.get('/groups/join/:code', async (request, reply) => {
    const params = codeParamSchema.parse(request.params);
    const { rows } = await systemPool.query(
      `SELECT g.name, g.avatar_media_id, (SELECT count(*)::int FROM conversation_participants p WHERE p.conversation_id=g.conversation_id) AS member_count, g.join_policy
       FROM groups g WHERE g.invite_code=$1`,
      [params.code],
    );
    if (!rows[0]) throw notFound('Invite not found');
    return reply.send({ preview: rows[0] });
  });

  app.post('/groups/join/:code', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = codeParamSchema.parse(request.params);
    const { rows } = await systemPool.query(
      'SELECT conversation_id, join_policy FROM groups WHERE invite_code=$1',
      [params.code],
    );
    if (!rows[0]) throw notFound('Invite not found');
    const cid = rows[0].conversation_id;
    const policy = rows[0].join_policy;
    if (policy === 'open_with_link') {
      try {
        await withUser(user_id, (client) =>
          client.query(
            `INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,'member')`,
            [cid, user_id],
          ),
        );
      } catch {
        // already member
      }
      return reply.send({ joined: true, conversation_id: cid });
    }
    // approval required or invite_only -> create request
    await systemPool.query(
      `INSERT INTO group_join_requests (conversation_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [cid, user_id],
    );
    return reply.status(202).send({ requested: true, conversation_id: cid });
  });

  // ---- join requests
  app.get('/groups/:conversation_id/join-requests', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const { rows: g } = await systemPool.query(
      'SELECT conversation_id FROM groups WHERE conversation_id=$1',
      [params.conversation_id],
    );
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const { rows } = await systemPool.query(
      `SELECT * FROM group_join_requests WHERE conversation_id=$1 AND status='pending' ORDER BY created_at ASC`,
      [params.conversation_id],
    );
    return reply.send({ requests: rows });
  });

  app.post('/groups/:conversation_id/join-requests/:request_id/approve', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationAndRequestParamSchema.parse(request.params);
    await assertAdmin(user_id, params.conversation_id);
    const { rows } = await systemPool.query(
      'SELECT user_id FROM group_join_requests WHERE id=$1 AND conversation_id=$2',
      [params.request_id, params.conversation_id],
    );
    if (!rows[0]) throw notFound('Request not found');
    const target = rows[0].user_id;
    await systemPool.query(`UPDATE group_join_requests SET status='approved' WHERE id=$1`, [
      params.request_id,
    ]);
    try {
      await withUser(user_id, (client) =>
        client.query(
          `INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,'member')`,
          [params.conversation_id, target],
        ),
      );
    } catch {
      /* already */
    }
    return reply.send({ ok: true });
  });

  app.post('/groups/:conversation_id/join-requests/:request_id/deny', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationAndRequestParamSchema.parse(request.params);
    await assertAdmin(user_id, params.conversation_id);
    await systemPool.query(
      `UPDATE group_join_requests SET status='denied' WHERE id=$1 AND conversation_id=$2`,
      [params.request_id, params.conversation_id],
    );
    return reply.send({ ok: true });
  });
}

async function assertMember(userId: string, conversationId: string) {
  const { rowCount } = await systemPool.query(
    'SELECT 1 FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
    [conversationId, userId],
  );
  if (!rowCount) throw forbidden();
}

async function assertAdmin(userId: string, conversationId: string) {
  const { rows } = await systemPool.query(
    'SELECT role FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2',
    [conversationId, userId],
  );
  if (!rows[0] || !['owner', 'admin'].includes(rows[0].role)) throw forbidden();
}
