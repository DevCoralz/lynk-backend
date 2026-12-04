import { systemPool } from '../../shared/db/pool.js';
import { badRequest, notFound } from '../../shared/lib/errors.js';
import { assertParticipant } from '../conversations/service.js';
import { sendMessage } from '../conversations/service.js';

export async function scheduleMessage(
  userId: string,
  conversationId: string,
  input: {
    text?: string;
    media_id?: string;
    sticker_id?: string;
    view_once?: boolean;
    send_at: string;
  },
) {
  await assertParticipant(userId, conversationId);
  const sendAt = new Date(input.send_at);
  if (isNaN(sendAt.getTime()) || sendAt.getTime() <= Date.now())
    throw badRequest('send_at must be in the future');
  if (sendAt.getTime() > Date.now() + 365 * 24 * 3600 * 1000)
    throw badRequest('send_at too far out');
  const { rows } = await systemPool.query(
    `INSERT INTO scheduled_messages (conversation_id, sender_id, text, media_id, sticker_id, view_once, send_at, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *`,
    [
      conversationId,
      userId,
      input.text ?? null,
      input.media_id ?? null,
      input.sticker_id ?? null,
      input.view_once ?? false,
      sendAt.toISOString(),
    ],
  );
  return rows[0];
}

export async function listScheduled(userId: string, conversationId?: string) {
  if (conversationId) {
    await assertParticipant(userId, conversationId);
    const { rows } = await systemPool.query(
      `SELECT * FROM scheduled_messages WHERE sender_id = $1 AND conversation_id = $2 AND status = 'pending' ORDER BY send_at ASC`,
      [userId, conversationId],
    );
    return rows;
  }
  const { rows } = await systemPool.query(
    `SELECT * FROM scheduled_messages WHERE sender_id = $1 AND status = 'pending' ORDER BY send_at ASC`,
    [userId],
  );
  return rows;
}

export async function updateScheduled(
  userId: string,
  id: string,
  input: { text?: string; send_at?: string },
) {
  const { rows: own } = await systemPool.query(
    'SELECT * FROM scheduled_messages WHERE id = $1 AND sender_id = $2',
    [id, userId],
  );
  if (!own[0]) throw notFound('Scheduled message not found');
  if (own[0].status !== 'pending') throw badRequest('Cannot edit non-pending scheduled message');
  const sets: string[] = [];
  const vals: unknown[] = [id];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (input.text !== undefined) add('text', input.text);
  if (input.send_at !== undefined) {
    const sendAt = new Date(input.send_at);
    if (isNaN(sendAt.getTime()) || sendAt.getTime() <= Date.now())
      throw badRequest('send_at must be in the future');
    add('send_at', sendAt.toISOString());
  }
  if (sets.length) {
    await systemPool.query(`UPDATE scheduled_messages SET ${sets.join(', ')} WHERE id = $1`, vals);
  }
  const { rows } = await systemPool.query('SELECT * FROM scheduled_messages WHERE id = $1', [id]);
  return rows[0];
}

export async function cancelScheduled(userId: string, id: string) {
  const { rowCount } = await systemPool.query(
    `UPDATE scheduled_messages SET status = 'cancelled' WHERE id = $1 AND sender_id = $2 AND status = 'pending'`,
    [id, userId],
  );
  if (!rowCount) throw notFound('Scheduled message not found');
}

// worker helper: process due scheduled messages
export async function processDueScheduled(): Promise<{
  processed: number;
  sent: number;
  failed: number;
}> {
  const { rows } = await systemPool.query(
    `SELECT * FROM scheduled_messages WHERE status = 'pending' AND send_at <= now() LIMIT 50`,
  );
  let sent = 0;
  let failed = 0;
  for (const sm of rows) {
    try {
      // validate participant at send time
      const { rows: p } = await systemPool.query(
        `SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
        [sm.conversation_id, sm.sender_id],
      );
      if (!p[0]) {
        await systemPool.query(`UPDATE scheduled_messages SET status = 'failed' WHERE id = $1`, [
          sm.id,
        ]);
        failed += 1;
        continue;
      }
      await sendMessage(
        sm.sender_id,
        sm.conversation_id,
        sm.text ?? '',
        sm.media_id,
        null,
        sm.view_once ?? false,
      );
      await systemPool.query(`UPDATE scheduled_messages SET status = 'sent' WHERE id = $1`, [
        sm.id,
      ]);
      sent += 1;
    } catch {
      await systemPool.query(`UPDATE scheduled_messages SET status = 'failed' WHERE id = $1`, [
        sm.id,
      ]);
      failed += 1;
    }
  }
  return { processed: rows.length, sent, failed };
}
