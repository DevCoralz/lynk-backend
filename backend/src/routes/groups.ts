import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { systemPool, withUser } from '../db/pool.js';
import { badRequest, forbidden, notFound, conflict } from '../lib/errors.js';
import { authMiddleware, currentUser } from '../middleware/auth.js';
import { requireProfileSetup } from '../middleware/profile.js';

const idSchema = z.string().uuid();

export async function groupRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/groups', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = z.object({
      name: z.string().trim().min(1).max(64),
      description: z.string().trim().max(512).optional(),
      member_ids: z.array(z.string().uuid()).default([]),
    }).parse(request.body);

    const client = await systemPool.connect();
    let conversationId = '';
    try {
      await client.query('BEGIN');
      const conv = await client.query(
        `INSERT INTO conversations (type, created_by) VALUES ('group', $1) RETURNING id`, [user_id],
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
        `INSERT INTO groups (conversation_id, name, description, owner_id) VALUES ($1,$2,$3,$4)`,
        [conversationId, body.name, body.description ?? null, user_id],
      );
      await client.query(
        `INSERT INTO group_settings (conversation_id) VALUES ($1) ON CONFLICT DO NOTHING`, [conversationId],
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
    const params = z.object({ conversation_id: idSchema }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT conversation_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    await assertMember(user_id, params.conversation_id);
    const { rows } = await systemPool.query(
      `SELECT g.*, (SELECT count(*)::int FROM conversation_participants p WHERE p.conversation_id=g.conversation_id) AS member_count
       FROM groups g WHERE g.conversation_id=$1`, [params.conversation_id],
    );
    return reply.send({ group: rows[0] });
  });

  app.patch('/groups/:conversation_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: idSchema }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT conversation_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const body = z.object({
      name: z.string().trim().min(1).max(64).optional(),
      description: z.string().trim().max(512).nullable().optional(),
    }).parse(request.body);
    const sets: string[] = []; const vals: unknown[] = [];
    if (body.name !== undefined) { vals.push(body.name); sets.push(`name=$${vals.length}`); }
    if (body.description !== undefined) { vals.push(body.description); sets.push(`description=$${vals.length}`); }
    if (!sets.length) throw badRequest('No fields');
    vals.push(params.conversation_id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(`UPDATE groups SET ${sets.join(',')}, updated_at=now() WHERE conversation_id=$${vals.length} RETURNING *`, vals),
    );
    return reply.send({ group: rows[0] });
  });

  app.post('/groups/:conversation_id/members', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: idSchema }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT conversation_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const body = z.object({ user_id: z.string().uuid(), role: z.enum(['member','admin']).default('member') }).parse(request.body);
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
    const params = z.object({ conversation_id: idSchema, user_id: z.string().uuid() }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT owner_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    if (g[0].owner_id === params.user_id) throw forbidden('Cannot remove the group owner');
    await assertAdmin(user_id, params.conversation_id);
    if (params.user_id === user_id) throw badRequest('Cannot remove yourself; leave instead');
    await withUser(user_id, (client) =>
      client.query('DELETE FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2', [params.conversation_id, params.user_id]),
    );
    return reply.status(204).send();
  });

  app.patch('/groups/:conversation_id/members/:user_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: idSchema, user_id: z.string().uuid() }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT owner_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    if (g[0].owner_id === params.user_id) throw forbidden('Cannot change the owner role');
    await assertAdmin(user_id, params.conversation_id);
    const body = z.object({ role: z.enum(['member','admin']) }).parse(request.body);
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
    const params = z.object({ conversation_id: idSchema }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT conversation_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    await assertMember(user_id, params.conversation_id);
    const { rows } = await systemPool.query('SELECT * FROM group_settings WHERE conversation_id=$1', [params.conversation_id]);
    return reply.send({ settings: rows[0] ?? null });
  });

  app.patch('/groups/:conversation_id/settings', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: idSchema }).parse(request.params);
    const { rows: g } = await systemPool.query('SELECT conversation_id FROM groups WHERE conversation_id=$1', [params.conversation_id]);
    if (!g[0]) throw notFound('Group not found');
    await assertAdmin(user_id, params.conversation_id);
    const body = z.object({
      who_can_send: z.enum(['all','admins']).optional(),
      who_can_add: z.enum(['all','admins']).optional(),
      who_can_edit_info: z.enum(['all','admins']).optional(),
      slow_mode_seconds: z.number().int().min(0).max(86400).optional(),
    }).parse(request.body);
    const sets: string[] = []; const vals: unknown[] = [];
    if (body.who_can_send !== undefined) { vals.push(body.who_can_send); sets.push(`who_can_send=$${vals.length}`); }
    if (body.who_can_add !== undefined) { vals.push(body.who_can_add); sets.push(`who_can_add=$${vals.length}`); }
    if (body.who_can_edit_info !== undefined) { vals.push(body.who_can_edit_info); sets.push(`who_can_edit_info=$${vals.length}`); }
    if (body.slow_mode_seconds !== undefined) { vals.push(body.slow_mode_seconds); sets.push(`slow_mode_seconds=$${vals.length}`); }
    if (!sets.length) throw badRequest('No fields');
    vals.push(params.conversation_id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(`UPDATE group_settings SET ${sets.join(',')}, updated_at=now() WHERE conversation_id=$${vals.length} RETURNING *`, vals),
    );
    return reply.send({ settings: rows[0] });
  });
}

async function assertMember(userId: string, conversationId: string) {
  const { rowCount } = await systemPool.query(
    'SELECT 1 FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2', [conversationId, userId],
  );
  if (!rowCount) throw forbidden();
}

async function assertAdmin(userId: string, conversationId: string) {
  const { rows } = await systemPool.query(
    'SELECT role FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2', [conversationId, userId],
  );
  if (!rows[0] || !['owner','admin'].includes(rows[0].role)) throw forbidden();
}