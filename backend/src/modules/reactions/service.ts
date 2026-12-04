import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, forbidden, notFound } from '../../shared/lib/errors.js';

export async function reactMessage(
  userId: string,
  messageId: string,
  emoji: string,
): Promise<void> {
  // access check: message visible to user
  const { rows } = await systemPool.query(
    `SELECT m.id, m.conversation_id, m.sender_id FROM messages m WHERE m.id = $1`,
    [messageId],
  );
  // allow if participant or channel post
  if (!rows[0]) throw notFound('Message not found');
  const msg = rows[0];
  if (msg.conversation_id) {
    const { rows: p } = await systemPool.query(
      `SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2`,
      [msg.conversation_id, userId],
    );
    if (!p[0] && msg.sender_id !== userId) throw forbidden();

    const { rows: c } = await systemPool.query(`SELECT type FROM conversations WHERE id = $1`, [
      msg.conversation_id,
    ]);
    if (c[0]?.type === 'group') {
      const { rows: gs } = await systemPool.query(
        `SELECT reactions_enabled, allowed_reactions FROM group_settings WHERE conversation_id = $1`,
        [msg.conversation_id],
      );
      const settings = gs[0] ?? { reactions_enabled: true, allowed_reactions: [] };
      if (settings.reactions_enabled === false) throw forbidden('Reactions disabled');
      const allowed = (settings.allowed_reactions as string[] | null) ?? [];
      if (allowed.length && !allowed.includes(emoji)) throw badRequest('Reaction not allowed');
    }
  }
  await withUser(userId, (client) =>
    client.query(
      `INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ($1,$2,$3)
       ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`,
      [messageId, userId, emoji],
    ),
  );
}

export async function unreactMessage(userId: string, messageId: string): Promise<void> {
  await withUser(userId, (client) =>
    client.query('DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2', [
      messageId,
      userId,
    ]),
  );
}

export async function listReactions(messageId: string): Promise<any[]> {
  const { rows } = await systemPool.query(
    `SELECT emoji, count(*)::int AS count, array_agg(user_id) AS user_ids
     FROM message_reactions WHERE message_id = $1 GROUP BY emoji`,
    [messageId],
  );
  return rows;
}

// Stickers
export async function listPacks(q?: string, official?: boolean): Promise<any[]> {
  let sql = 'SELECT * FROM sticker_packs WHERE true';
  const params: unknown[] = [];
  if (official) {
    sql += ' AND is_official = true';
  }
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    sql += ` AND lower(name) LIKE $${params.length}`;
  }
  sql += ' ORDER BY created_at DESC LIMIT 100';
  const { rows } = await systemPool.query(sql, params);
  return rows;
}

export async function getPack(packId: string): Promise<any> {
  const { rows } = await systemPool.query('SELECT * FROM sticker_packs WHERE id = $1', [packId]);
  if (!rows[0]) throw notFound('Pack not found');
  const { rows: stickers } = await systemPool.query(
    'SELECT * FROM stickers WHERE pack_id = $1 ORDER BY position ASC',
    [packId],
  );
  return { ...rows[0], stickers };
}

export async function savePack(userId: string, packId: string): Promise<void> {
  await systemPool.query(
    `INSERT INTO user_sticker_packs (user_id, pack_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
    [userId, packId],
  );
}

export async function unsavePack(userId: string, packId: string): Promise<void> {
  await systemPool.query('DELETE FROM user_sticker_packs WHERE user_id = $1 AND pack_id = $2', [
    userId,
    packId,
  ]);
}

export async function listFavorites(userId: string): Promise<any[]> {
  const { rows } = await systemPool.query(
    `SELECT s.* FROM stickers s JOIN sticker_favorites f ON f.sticker_id = s.id WHERE f.user_id = $1`,
    [userId],
  );
  return rows;
}

export async function favoriteSticker(userId: string, stickerId: string): Promise<void> {
  await systemPool.query(
    `INSERT INTO sticker_favorites (user_id, sticker_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
    [userId, stickerId],
  );
}

export async function unfavoriteSticker(userId: string, stickerId: string): Promise<void> {
  await systemPool.query('DELETE FROM sticker_favorites WHERE user_id = $1 AND sticker_id = $2', [
    userId,
    stickerId,
  ]);
}

export async function createPack(
  userId: string,
  name: string,
  stickerMediaIds: string[],
): Promise<any> {
  const client = await systemPool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO sticker_packs (name, author_id, is_official) VALUES ($1,$2,false) RETURNING *`,
      [name, userId],
    );
    const pack = rows[0];
    for (let i = 0; i < stickerMediaIds.length; i++) {
      await client.query(`INSERT INTO stickers (pack_id, media_id, position) VALUES ($1,$2,$3)`, [
        pack.id,
        stickerMediaIds[i],
        i,
      ]);
    }
    await client.query('COMMIT');
    return pack;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
