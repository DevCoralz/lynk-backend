import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, forbidden, HttpError } from '../../shared/lib/errors.js';
import { ERROR_CODES } from '../../shared/error-codes.js';
import { isBlockedEither, canMessage } from '../../shared/visibility.js';
import { emitToConversation, emitToUser } from '../../shared/realtime/hub.js';
import { enqueueMessageUpdate } from '../../modules/bots/updates.js';

/** Messages are plain text: drop tags and control characters before storing. */
export function sanitizeText(input: string): string {
  return (
    input
      .replace(/<[^>]*>/g, '')
      // Keep newlines and tabs, drop the rest of the control range.
      // eslint-disable-next-line no-control-regex -- matching control characters is the point here
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .trim()
  );
}

export type ChatMessage = {
  id: string;
  conversation_id: string;
  sender_id: string;
  text: string | null;
  media_id: string | null;
  sticker_id: string | null;
  view_once: boolean;
  view_once_text: boolean;
  silent: boolean;
  opened_at: Date | null;
  created_at: Date;
  deleted: boolean;
  reply_markup: unknown;
};

export type MessageRow = {
  id: string;
  conversation_id: string;
  sender_id: string;
  text: string;
  media_id: string | null;
  sticker_id: string | null;
  view_once: boolean;
  view_once_text: boolean;
  silent: boolean;
  opened_at: Date | null;
  created_at: Date;
  deleted_at: Date | null;
  reply_markup: unknown;
};

export function serializeMessage(row: MessageRow, viewerId?: string) {
  let text: string | null = row.text;
  if (row.view_once_text && !row.opened_at && row.sender_id !== viewerId) {
    text = null;
  }
  return {
    message_id: row.id,
    conversation_id: row.conversation_id,
    sender_id: row.sender_id,
    text,
    media_id: row.media_id ?? null,
    sticker_id: row.sticker_id ?? null,
    view_once: Boolean(row.view_once),
    view_once_text: Boolean(row.view_once_text),
    opened_at: row.opened_at ?? null,
    created_at: row.created_at,
    deleted: Boolean(row.deleted_at),
    reply_markup: row.reply_markup ?? null,
  };
}

const MESSAGE_COLUMNS =
  '  id, conversation_id, sender_id, text, media_id, sticker_id, view_once, view_once_text, silent, opened_at, created_at, deleted_at, reply_markup';

/** 403 unless the user has a live (not hidden) participant row. */
export async function assertParticipant(userId: string, conversationId: string) {
  const row = await withUser(userId, async (client) => {
    const { rows } = await client.query(
      `SELECT id, last_read_at, deleted_at FROM conversation_participants
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    return rows[0] ?? null;
  });

  if (!row) {
    // Same answer for "does not exist" and "not yours", so ids cannot be probed.
    throw forbidden('You are not a participant in this conversation');
  }

  return row as { id: string; last_read_at: Date | null; deleted_at: Date | null };
}

/** Validates, stores and broadcasts one message. Shared by REST and sockets. */
export async function sendMessage(
  userId: string,
  conversationId: string,
  rawText: string,
  mediaId: string | null = null,
  replyMarkup: unknown = null,
  viewOnce: boolean = false,
  viewOnceText: boolean = false,
  stickerId: string | null = null,
) {
  const text = sanitizeText(rawText);
  if (!text && !mediaId && !stickerId) {
    throw badRequest('Message text, media, or sticker is required');
  }
  if (viewOnce && !mediaId) {
    throw badRequest('view_once requires media');
  }
  if (viewOnceText && !text) {
    throw badRequest('view_once_text requires text');
  }

  await assertParticipant(userId, conversationId);

  // Group permission enforcement (who_can_send + slow mode).
  const { rows: convRows } = await systemPool.query(
    'SELECT type FROM conversations WHERE id = $1',
    [conversationId],
  );
  if (convRows[0]?.type === 'group') {
    const { rows: gSettings } = await systemPool.query(
      'SELECT who_can_send, slow_mode_seconds FROM group_settings WHERE conversation_id = $1',
      [conversationId],
    );
    const gs = gSettings[0] ?? { who_can_send: 'all', slow_mode_seconds: 0 };
    if (gs.who_can_send === 'admins') {
      const { rows: roleRows } = await systemPool.query(
        'SELECT role FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
        [conversationId, userId],
      );
      if (!roleRows[0] || !['owner', 'admin'].includes(roleRows[0].role)) {
        throw new HttpError(403, ERROR_CODES.NOT_ALLOWED, 'Not allowed');
      }
    }
    if ((gs.slow_mode_seconds ?? 0) > 0) {
      const { rows: lastRows } = await systemPool.query(
        'SELECT created_at FROM messages WHERE conversation_id = $1 AND sender_id = $2 ORDER BY created_at DESC LIMIT 1',
        [conversationId, userId],
      );
      if (lastRows[0]) {
        const elapsed = (Date.now() - new Date(lastRows[0].created_at).getTime()) / 1000;
        if (elapsed < gs.slow_mode_seconds) {
          throw new HttpError(429, ERROR_CODES.TOO_MANY_REQUESTS, 'Slow mode is active');
        }
      }
    }
  }

  // Determine the other participant (direct conversation) for block/privacy checks.
  const { rows: partRows } = await systemPool.query(
    'SELECT user_id FROM conversation_participants WHERE conversation_id = $1',
    [conversationId],
  );
  const otherIds = partRows.map((r) => r.user_id as string).filter((id) => id !== userId);
  const otherId = otherIds.length === 1 ? otherIds[0] : null;

  let silent = false;
  if (otherId) {
    const blocked = await isBlockedEither(userId, otherId);
    if (blocked) {
      silent = true;
    } else {
      const { rows: sRows } = await systemPool.query(
        'SELECT message_permission FROM user_settings WHERE user_id = $1',
        [otherId],
      );
      const setting = (sRows[0]?.message_permission as string) ?? 'everyone';
      const allowed = await canMessage(userId, otherId, setting as any);
      if (!allowed) {
        throw new HttpError(403, ERROR_CODES.NOT_ALLOWED, 'Not allowed');
      }
    }
  }

  // If a media id is supplied, it must belong to this user.
  if (mediaId) {
    const { rows } = await withUser(userId, (client) =>
      client.query('SELECT id FROM media WHERE id = $1', [mediaId]),
    );
    if (!rows[0]) throw badRequest('Invalid media id');
  }

  if (stickerId) {
    const { rows } = await systemPool.query('SELECT id FROM stickers WHERE id = $1', [stickerId]);
    if (!rows[0]) throw badRequest('Invalid sticker id');
  }

  const row = await withUser(userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO messages (conversation_id, sender_id, text, media_id, sticker_id, reply_markup, view_once, view_once_text, silent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${MESSAGE_COLUMNS}`,
      [
        conversationId,
        userId,
        text,
        mediaId,
        stickerId,
        replyMarkup ? JSON.stringify(replyMarkup) : null,
        viewOnce,
        viewOnceText,
        silent,
      ],
    );
    const message = rows[0];
    if (!silent) {
      // The conversation list sorts on this, so keep it in the same transaction.
      await client.query('UPDATE conversations SET last_message_at = $2 WHERE id = $1', [
        conversationId,
        message.created_at,
      ]);
    }
    return message;
  });

  const message = serializeMessage(row as MessageRow);
  if (!silent) {
    emitToConversation(conversationId, 'message:new', message);
    // A bot in this conversation gets the message as a Bot API update.
    await enqueueMessageUpdate(conversationId, row as MessageRow, userId).catch(() => undefined);
  }

  return message;
}

/** Sets last_read_at and flips the other side's messages to `read`. */
export async function markConversationRead(userId: string, conversationId: string) {
  await assertParticipant(userId, conversationId);

  const readAt = await withUser(userId, async (client) => {
    const { rows } = await client.query(
      `UPDATE conversation_participants SET last_read_at = now()
       WHERE conversation_id = $1 AND user_id = $2
       RETURNING last_read_at`,
      [conversationId, userId],
    );
    await client.query(
      `UPDATE messages SET status = 'read'
       WHERE conversation_id = $1 AND sender_id <> $2 AND status <> 'read'
         AND NOT EXISTS (
           SELECT 1 FROM blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = messages.sender_id)
              OR (b.blocker_id = messages.sender_id AND b.blocked_id = $2)
         )`,
      [conversationId, userId],
    );
    return rows[0]?.last_read_at as Date;
  });

  // Read receipts are suppressed for blocked pairs.
  const { rows: partRows } = await systemPool.query(
    'SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND deleted_at IS NULL',
    [conversationId],
  );
  const targets = new Set<string>(partRows.map((row) => row.user_id as string));
  for (const targetId of targets) {
    if (targetId === userId) continue;
    if (await isBlockedEither(userId, targetId)) continue;
    emitToUser(targetId, 'message:read', {
      conversation_id: conversationId,
      reader_id: userId,
      read_at: readAt,
    });
  }

  return readAt;
}

/** Conversation rooms a socket should join when it connects. */
export async function conversationIdsForUser(userId: string): Promise<string[]> {
  return withUser(userId, async (client) => {
    const { rows } = await client.query(
      `SELECT conversation_id FROM conversation_participants
       WHERE user_id = $1 AND deleted_at IS NULL`,
      [userId],
    );
    return rows.map((row) => row.conversation_id as string);
  });
}
