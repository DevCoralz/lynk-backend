import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';

const idSchema = z.string().uuid();

async function loadChannel(id: string) {
  const { rows } = await systemPool.query(
    `SELECT c.*, (SELECT count(*)::int FROM channel_followers f WHERE f.channel_id = c.id) AS follower_count,
            EXISTS (SELECT 1 FROM channel_followers f WHERE f.channel_id = c.id AND f.user_id = $2) AS following
     FROM channels c WHERE c.id = $1`, [id, /*placeholder*/ '00000000-0000-0000-0000-000000000000'],
  );
  // re-query with proper user below is not possible here; callers pass userId. So instead do two-step.
  return rows[0];
}

// The above helper is awkward with user context; do explicit queries in handlers instead.
export async function channelRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/channels', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = z.object({
      name: z.string().trim().min(1).max(64),
      username: z.string().trim().toLowerCase().min(3).max(32).optional(),
      description: z.string().trim().max(512).optional(),
      is_public: z.boolean().default(true),
    }).parse(request.body);

    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO channels (owner_id, name, username, description, is_public) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [user_id, body.name, body.username ?? null, body.description ?? null, body.is_public],
      ),
    );
    await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO channel_followers (channel_id, user_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`,
        [rows[0].id, user_id],
      ),
    );
    return reply.status(201).send({ channel: rows[0] });
  });

  app.get('/channels', async (request, reply) => {
    const { user_id } = currentUser(request);
    const query = z.object({ q: z.string().trim().optional(), mine: z.coerce.boolean().optional() }).parse(request.query);
    let sql = `SELECT c.*, (SELECT count(*)::int FROM channel_followers f WHERE f.channel_id = c.id) AS follower_count,
               EXISTS (SELECT 1 FROM channel_followers f WHERE f.channel_id = c.id AND f.user_id = $1) AS following
               FROM channels c WHERE (c.is_public = true OR EXISTS (SELECT 1 FROM channel_followers f WHERE f.channel_id = c.id AND f.user_id = $1))`;
    const params: unknown[] = [user_id];
    if (query.mine) sql += ` AND EXISTS (SELECT 1 FROM channel_followers f WHERE f.channel_id = c.id AND f.user_id = $1 AND f.role IN ('owner','admin'))`;
    if (query.q) { params.push(`%${query.q}%`); sql += ` AND (c.name ILIKE $${params.length} OR c.username ILIKE $${params.length})`; }
    sql += ` ORDER BY c.created_at DESC LIMIT 50`;
    const { rows } = await systemPool.query(sql, params);
    return reply.send({ channels: rows });
  });

  app.get('/channels/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows } = await systemPool.query(
      `SELECT c.*, (SELECT count(*)::int FROM channel_followers f WHERE f.channel_id = c.id) AS follower_count,
              EXISTS (SELECT 1 FROM channel_followers f WHERE f.channel_id = c.id AND f.user_id = $2) AS following
       FROM channels c WHERE c.id = $1`, [params.id, user_id],
    );
    if (!rows[0]) throw notFound('Channel not found');
    const channel = rows[0];
    if (!channel.is_public && !channel.following) throw forbidden('You do not have access to this channel');
    return reply.send({ channel });
  });

  app.patch('/channels/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(64).optional(),
      description: z.string().trim().max(512).nullable().optional(),
      is_public: z.boolean().optional(),
    }).parse(request.body);

    const { rows: perm } = await systemPool.query(
      `SELECT f.role FROM channel_followers f JOIN channels c ON c.id = f.channel_id
       WHERE f.channel_id = $1 AND f.user_id = $2`, [params.id, user_id],
    );
    if (!perm[0]) {
      const { rows: exists } = await systemPool.query('SELECT id FROM channels WHERE id = $1', [params.id]);
      if (!exists[0]) throw notFound('Channel not found');
      throw forbidden();
    }
    if (!['owner', 'admin'].includes(perm[0].role)) throw forbidden();

    const sets: string[] = []; const vals: unknown[] = [];
    if (body.name !== undefined) { vals.push(body.name); sets.push(`name = $${vals.length}`); }
    if (body.description !== undefined) { vals.push(body.description); sets.push(`description = $${vals.length}`); }
    if (body.is_public !== undefined) { vals.push(body.is_public); sets.push(`is_public = $${vals.length}`); }
    if (!sets.length) throw badRequest('No fields to update');
    vals.push(params.id);
    const { rows } = await withUser(user_id, (client) =>
      client.query(`UPDATE channels SET ${sets.join(',')}, updated_at = now() WHERE id = $${vals.length} RETURNING *`, vals),
    );
    return reply.send({ channel: rows[0] });
  });

  app.delete('/channels/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows } = await systemPool.query('SELECT owner_id FROM channels WHERE id = $1', [params.id]);
    if (!rows[0]) throw notFound('Channel not found');
    if (rows[0].owner_id !== user_id) throw forbidden();
    await withUser(user_id, (client) =>
      client.query('DELETE FROM channels WHERE id = $1 AND owner_id = $2', [params.id, user_id]),
    );
    return reply.status(204).send();
  });

  app.post('/channels/:id/follow', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows } = await systemPool.query('SELECT is_public FROM channels WHERE id = $1', [params.id]);
    if (!rows[0]) throw notFound('Channel not found');
    if (!rows[0].is_public) {
      const { rows: f } = await systemPool.query('SELECT 1 FROM channel_followers WHERE channel_id = $1 AND user_id = $2', [params.id, user_id]);
      if (!f[0]) throw forbidden('This channel is private');
    }
    try {
      await withUser(user_id, (client) =>
        client.query(`INSERT INTO channel_followers (channel_id, user_id) VALUES ($1,$2)`, [params.id, user_id]),
      );
    } catch {
      throw conflict('Already following');
    }
    return reply.status(204).send();
  });

  app.delete('/channels/:id/follow', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows } = await systemPool.query('SELECT id FROM channels WHERE id = $1', [params.id]);
    if (!rows[0]) throw notFound('Channel not found');
    await withUser(user_id, (client) =>
      client.query('DELETE FROM channel_followers WHERE channel_id = $1 AND user_id = $2 AND role = \'follower\'', [params.id, user_id]),
    );
    return reply.status(204).send();
  });

  app.get('/channels/:id/posts', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const query = z.object({ cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(request.query);
    const { rows: ch } = await systemPool.query('SELECT is_public FROM channels WHERE id = $1', [params.id]);
    if (!ch[0]) throw notFound('Channel not found');
    if (!ch[0].is_public) {
      const { rows: f } = await systemPool.query('SELECT 1 FROM channel_followers WHERE channel_id = $1 AND user_id = $2', [params.id, user_id]);
      if (!f[0]) throw forbidden('You do not have access to this channel');
    }
    const { rows } = await systemPool.query(
      `SELECT p.*, (SELECT count(*)::int FROM channel_reactions r WHERE r.post_id = p.id) AS reaction_count
       FROM channel_posts p WHERE p.channel_id = $1
       ORDER BY p.created_at DESC LIMIT $2`, [params.id, query.limit],
    );
    return reply.send({ posts: rows });
  });

  app.post('/channels/:id/posts', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({ text: z.string().trim().max(5000).optional(), media_id: z.string().uuid().optional() }).parse(request.body);
    if (!body.text && !body.media_id) throw badRequest('text or media required');

    const { rows: exists } = await systemPool.query('SELECT id FROM channels WHERE id = $1', [params.id]);
    if (!exists[0]) throw notFound('Channel not found');
    const { rows: perm } = await systemPool.query(
      `SELECT role FROM channel_followers WHERE channel_id = $1 AND user_id = $2`, [params.id, user_id],
    );
    if (!perm[0] || !['owner', 'admin'].includes(perm[0].role)) throw forbidden();

    const { rows } = await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO channel_posts (channel_id, author_id, text, media_id) VALUES ($1,$2,$3,$4) RETURNING *`,
        [params.id, user_id, body.text ?? null, body.media_id ?? null],
      ),
    );
    return reply.status(201).send({ post: rows[0] });
  });

  app.post('/channels/posts/:id/react', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ emoji: z.string().min(1).max(8) }).parse(request.body);
    const { rows: post } = await systemPool.query('SELECT channel_id FROM channel_posts WHERE id = $1', [params.id]);
    if (!post[0]) throw notFound('Post not found');
    const { rows: ch } = await systemPool.query('SELECT is_public FROM channels WHERE id = $1', [post[0].channel_id]);
    if (!ch[0]) throw notFound('Channel not found');
    if (!ch[0].is_public) {
      const { rows: f } = await systemPool.query('SELECT 1 FROM channel_followers WHERE channel_id = $1 AND user_id = $2', [post[0].channel_id, user_id]);
      if (!f[0]) throw forbidden('You do not have access to this channel');
    }
    await withUser(user_id, (client) =>
      client.query(
        `INSERT INTO channel_reactions (post_id, user_id, emoji) VALUES ($1,$2,$3)
         ON CONFLICT (post_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`,
        [params.id, user_id, body.emoji],
      ),
    );
    return reply.status(204).send();
  });

  // ---- avatar
  app.patch('/channels/:id/avatar', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({ media_id: z.string().uuid() }).parse(request.body);
    const { rows: perm } = await systemPool.query('SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [params.id, user_id]);
    if (!perm[0] || !['owner','admin'].includes(perm[0].role)) throw forbidden();
    await systemPool.query('UPDATE channels SET avatar_media_id=$2, updated_at=now() WHERE id=$1', [params.id, body.media_id]);
    return reply.send({ ok: true });
  });

  // ---- invite link
  app.post('/channels/:id/invite-link', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows: perm } = await systemPool.query('SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [params.id, user_id]);
    if (!perm[0] || !['owner','admin'].includes(perm[0].role)) throw forbidden();
    const code = Math.random().toString(36).slice(2, 10);
    await systemPool.query('UPDATE channels SET invite_code=$2, updated_at=now() WHERE id=$1', [params.id, code]);
    return reply.send({ code, url: `lynk.app/join/${code}` });
  });

  app.delete('/channels/:id/invite-link', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows: perm } = await systemPool.query('SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [params.id, user_id]);
    if (!perm[0] || !['owner','admin'].includes(perm[0].role)) throw forbidden();
    await systemPool.query('UPDATE channels SET invite_code=NULL, updated_at=now() WHERE id=$1', [params.id]);
    return reply.status(204).send();
  });

  app.get('/channels/join/:code', async (request, reply) => {
    const params = z.object({ code: z.string() }).parse(request.params);
    const { rows } = await systemPool.query('SELECT id, name, avatar_media_id, description, is_public FROM channels WHERE invite_code=$1', [params.code]);
    if (!rows[0]) throw notFound('Invite not found');
    return reply.send({ preview: rows[0] });
  });

  app.post('/channels/join/:code', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ code: z.string() }).parse(request.params);
    const { rows } = await systemPool.query('SELECT id FROM channels WHERE invite_code=$1', [params.code]);
    if (!rows[0]) throw notFound('Invite not found');
    const cid = rows[0].id;
    try {
      await withUser(user_id, (client) =>
        client.query(`INSERT INTO channel_followers (channel_id, user_id) VALUES ($1,$2)`, [cid, user_id]),
      );
    } catch { /* already */ }
    // record follow event
    await systemPool.query(`INSERT INTO channel_follower_events (channel_id, user_id, event) VALUES ($1,$2,'followed')`, [cid, user_id]);
    return reply.send({ joined: true, channel_id: cid });
  });

  // ---- comments
  app.post('/channels/posts/:id/comments', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ text: z.string().trim().min(1).max(2000) }).parse(request.body);
    const { rows: post } = await systemPool.query('SELECT channel_id FROM channel_posts WHERE id=$1', [params.id]);
    if (!post[0]) throw notFound('Post not found');
    const { rows: ch } = await systemPool.query('SELECT is_public, comments_enabled FROM channels WHERE id=$1', [post[0].channel_id]);
    if (!ch[0]) throw notFound('Channel not found');
    if (!ch[0].is_public) {
      const { rows: f } = await systemPool.query('SELECT 1 FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [post[0].channel_id, user_id]);
      if (!f[0]) throw forbidden();
    }
    if (ch[0].comments_enabled === false) throw forbidden('Comments disabled');
    const { rows } = await systemPool.query(
      `INSERT INTO channel_post_comments (post_id, author_id, text) VALUES ($1,$2,$3) RETURNING *`,
      [params.id, user_id, body.text],
    );
    return reply.status(201).send({ comment: rows[0] });
  });

  app.get('/channels/posts/:id/comments', async (request, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const query = z.object({ cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(request.query);
    const { rows } = await systemPool.query(
      `SELECT * FROM channel_post_comments WHERE post_id=$1 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT $2`,
      [params.id, query.limit],
    );
    return reply.send({ comments: rows });
  });

  app.delete('/channels/posts/:id/comments/:comment_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: z.string().uuid(), comment_id: z.string().uuid() }).parse(request.params);
    const { rows: c } = await systemPool.query('SELECT author_id, post_id FROM channel_post_comments WHERE id=$1', [params.comment_id]);
    if (!c[0]) throw notFound('Comment not found');
    // admin check
    const { rows: post } = await systemPool.query('SELECT channel_id FROM channel_posts WHERE id=$1', [params.id]);
    const { rows: perm } = await systemPool.query('SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [post[0].channel_id, user_id]);
    const isAdmin = perm[0] && ['owner','admin'].includes(perm[0].role);
    if (c[0].author_id !== user_id && !isAdmin) throw forbidden();
    await systemPool.query('UPDATE channel_post_comments SET deleted_at=now() WHERE id=$1', [params.comment_id]);
    return reply.status(204).send();
  });

  // ---- view count
  app.post('/channels/posts/:id/view', async (request, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    await systemPool.query('UPDATE channel_posts SET view_count = view_count + 1 WHERE id=$1', [params.id]);
    return reply.status(204).send();
  });

  // ---- analytics
  app.get('/channels/:id/analytics', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema }).parse(request.params);
    const { rows: perm } = await systemPool.query('SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [params.id, user_id]);
    if (!perm[0] || !['owner','admin'].includes(perm[0].role)) throw forbidden();
    const { rows: followers } = await systemPool.query('SELECT count(*)::int AS total FROM channel_followers WHERE channel_id=$1', [params.id]);
    const { rows: growth } = await systemPool.query(
      `SELECT date_trunc('day', created_at)::date AS date, count(*)::int AS count
       FROM channel_follower_events WHERE channel_id=$1 AND event='followed'
       GROUP BY 1 ORDER BY 1 DESC LIMIT 30`, [params.id],
    );
    const { rows: topPosts } = await systemPool.query(
      `SELECT id, view_count, (SELECT count(*)::int FROM channel_reactions r WHERE r.post_id=p.id) AS reactions,
              (SELECT count(*)::int FROM channel_post_comments c WHERE c.post_id=p.id AND c.deleted_at IS NULL) AS comments
       FROM channel_posts p WHERE channel_id=$1 ORDER BY view_count DESC LIMIT 10`, [params.id],
    );
    const { rows: avg } = await systemPool.query(
      `SELECT coalesce(avg(view_count),0)::float AS avg_views FROM channel_posts WHERE channel_id=$1`, [params.id],
    );
    return reply.send({
      followers_total: followers[0].total,
      followers_growth: growth,
      top_posts: topPosts,
      avg_views_per_post: avg[0].avg_views,
    });
  });

  app.get('/channels/:id/analytics/posts/:post_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: idSchema, post_id: z.string().uuid() }).parse(request.params);
    const { rows: perm } = await systemPool.query('SELECT role FROM channel_followers WHERE channel_id=$1 AND user_id=$2', [params.id, user_id]);
    if (!perm[0] || !['owner','admin'].includes(perm[0].role)) throw forbidden();
    const { rows: post } = await systemPool.query('SELECT view_count FROM channel_posts WHERE id=$1', [params.post_id]);
    const { rows: reactions } = await systemPool.query('SELECT emoji, count(*)::int AS count FROM channel_reactions WHERE post_id=$1 GROUP BY emoji', [params.post_id]);
    const { rows: cc } = await systemPool.query('SELECT count(*)::int AS count FROM channel_post_comments WHERE post_id=$1 AND deleted_at IS NULL', [params.post_id]);
    return reply.send({ views: post[0]?.view_count ?? 0, reactions, comment_count: cc[0].count });
  });

}
