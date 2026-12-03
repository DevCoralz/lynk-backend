import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { HttpError, badRequest, forbidden, notFound } from '../../shared/lib/errors.js';
import { CHAT_USER_COLUMNS, serializeChatUser } from '../../shared/lib/user.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import { isOnline } from '../../shared/realtime/presence.js';
import {
  assertParticipant,
  markConversationRead,
  messageTextSchema,
  sanitizeText,
  sendMessage,
  serializeMessage,
} from './service.js';
import { downloadMedia, sanitizeFileName } from '../media/service.js';
import { deleteFromChannel } from '../../services/telegram.js';
import { emitToUser } from '../../shared/realtime/hub.js';
import { enqueueCallbackQuery } from '../../modules/bots/updates.js';
import {
  conversationLimiter,
  enforceLimit,
  messageLimiter,
} from '../../services/rate-limit.js';

const conversationIdSchema = z.string().uuid('Not a valid conversation id');
const messageIdSchema = z.string().uuid('Not a valid message id');

const createSchema = z.object({ other_user_id: z.string().uuid('other_user_id must be a user id') });
const messageSchema = z.object({
  text: messageTextSchema.optional().default(''),
  media_id: z.string().uuid('Invalid media id').optional(),
  sticker_id: z.string().uuid('Invalid sticker id').optional(),
  view_once: z.boolean().optional().default(false),
  view_once_text: z.boolean().optional().default(false),
});
const historySchema = z.object({
  cursor: z.string().uuid('cursor must be a message id').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

const MESSAGE_COLUMNS =
  'id, conversation_id, sender_id, text, media_id, view_once, opened_at, created_at, deleted_at, reply_markup';

export async function conversationRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  // ------------------------------------------------------- create or get
  app.post('/conversations', async (request, reply) => {
    const { user_id } = currentUser(request);
    enforceLimit(conversationLimiter, user_id, 'You are opening conversations too quickly');

    const body = createSchema.parse(request.body);
    if (body.other_user_id === user_id) {
      throw badRequest('You cannot start a conversation with yourself');
    }

    const { rows: others } = await systemPool.query(
      'SELECT id, profile_setup_completed FROM users WHERE id = $1',
      [body.other_user_id],
    );
    const other = others[0];
    if (!other) {
      throw notFound('User not found');
    }
    if (!other.profile_setup_completed) {
      throw badRequest('That user has not finished setting up their profile');
    }

    // One lock per user pair: a double tap cannot create two threads.
    const pairKey = [user_id, body.other_user_id].sort().join(':');
    const client = await systemPool.connect();
    let conversationId = '';
    let created = false;

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [pairKey]);

      const existing = await client.query(
        `SELECT c.id FROM conversations c
         JOIN conversation_participants a ON a.conversation_id = c.id AND a.user_id = $1
         JOIN conversation_participants b ON b.conversation_id = c.id AND b.user_id = $2
         WHERE c.type = 'direct'
         LIMIT 1`,
        [user_id, body.other_user_id],
      );

      if (existing.rows[0]) {
        conversationId = existing.rows[0].id;
        // Re-opening a hidden conversation brings it back for this user only.
        await client.query(
          `UPDATE conversation_participants SET deleted_at = NULL
           WHERE conversation_id = $1 AND user_id = $2`,
          [conversationId, user_id],
        );
      } else {
        const inserted = await client.query(
          `INSERT INTO conversations (type, created_by) VALUES ('direct', $1) RETURNING id`,
          [user_id],
        );
        conversationId = inserted.rows[0].id;
        await client.query(
          `INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2), ($1, $3)`,
          [conversationId, user_id, body.other_user_id],
        );
        created = true;
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    const { rows: otherRows } = await systemPool.query(
      `SELECT ${CHAT_USER_COLUMNS} FROM users WHERE id = $1`,
      [body.other_user_id],
    );

    return reply.status(created ? 201 : 200).send({
      conversation: {
        conversation_id: conversationId,
        other_user: serializeChatUser(otherRows[0], isOnline(body.other_user_id)),
      },
      created,
    });
  });

  // ------------------------------------------------------------- list mine
  app.get('/conversations', async (request, reply) => {
    const { user_id } = currentUser(request);

    // Owner pool: this needs the other participant's public columns. The
    // WHERE on my own participant row is the membership check.
    const { rows } = await systemPool.query(
      `SELECT c.id, c.last_message_at,
              p.last_read_at, p.joined_at,
              o.user_id AS other_id,
              ou.username, ou.name, ou.profile_pic, ou.is_bot, ou.last_seen_at,
              m.text AS last_text, m.created_at AS last_created_at,
              m.sender_id AS last_sender_id, m.deleted_at AS last_deleted_at,
              (
                SELECT count(*)::int FROM messages um
                WHERE um.conversation_id = c.id
                  AND um.sender_id <> $1
                  AND um.created_at > coalesce(p.last_read_at, p.joined_at)
                  AND um.deleted_at IS NULL
              ) AS unread_count
       FROM conversation_participants p
       JOIN conversations c ON c.id = p.conversation_id
       JOIN conversation_participants o ON o.conversation_id = c.id AND o.user_id <> $1
       JOIN users ou ON ou.id = o.user_id
       LEFT JOIN LATERAL (
         SELECT text, created_at, sender_id, deleted_at FROM messages
         WHERE conversation_id = c.id
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       ) m ON true
       WHERE p.user_id = $1 AND p.deleted_at IS NULL
       ORDER BY coalesce(c.last_message_at, c.created_at) DESC
       LIMIT 100`,
      [user_id],
    );

    return reply.send({
      conversations: rows.map((row) => ({
        conversation_id: row.id,
        other_user: serializeChatUser(
          {
            id: row.other_id,
            username: row.username,
            name: row.name,
            profile_pic: row.profile_pic,
            is_bot: row.is_bot,
            last_seen_at: row.last_seen_at,
          },
          isOnline(row.other_id),
        ),
        last_message: row.last_text
          ? {
              text: row.last_text,
              created_at: row.last_created_at,
              sender_id: row.last_sender_id,
              deleted: Boolean(row.last_deleted_at),
            }
          : null,
        unread_count: row.unread_count,
      })),
    });
  });

  // -------------------------------------------------------- one conversation
  app.get('/conversations/:conversation_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: conversationIdSchema }).parse(request.params);

    await assertParticipant(user_id, params.conversation_id);

    const { rows } = await systemPool.query(
      `SELECT id, type, created_by, last_message_at, created_at, updated_at
       FROM conversations WHERE id = $1`,
      [params.conversation_id],
    );
    if (!rows[0]) {
      throw notFound('Conversation not found');
    }

    const { rows: participants } = await systemPool.query(
      `SELECT u.id, u.username, u.name, u.profile_pic, u.is_bot, u.last_seen_at,
              p.last_read_at, p.joined_at
       FROM conversation_participants p
       JOIN users u ON u.id = p.user_id
       WHERE p.conversation_id = $1
       ORDER BY p.joined_at ASC`,
      [params.conversation_id],
    );

    return reply.send({
      conversation: {
        conversation_id: rows[0].id,
        type: rows[0].type,
        created_by: rows[0].created_by,
        last_message_at: rows[0].last_message_at,
        created_at: rows[0].created_at,
        participants: participants.map((row) => ({
          ...serializeChatUser(row, isOnline(row.id)),
          last_read_at: row.last_read_at,
          joined_at: row.joined_at,
        })),
      },
    });
  });

  // Leave / hide for me only; the other side keeps the thread.
  app.delete('/conversations/:conversation_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: conversationIdSchema }).parse(request.params);

    const { rowCount } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE conversation_participants SET deleted_at = now()
         WHERE conversation_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
        [params.conversation_id, user_id],
      ),
    );
    if (!rowCount) {
      throw notFound('Conversation not found');
    }

    return reply.status(204).send();
  });

  // -------------------------------------------------------------- messages
  app.post('/conversations/:conversation_id/messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: conversationIdSchema }).parse(request.params);
    const body = messageSchema.parse(request.body);
    const text = body.text ?? '';
    // Reject empty messages before spending the user's quota.
    if (!sanitizeText(text) && !body.media_id) {
      throw badRequest('Message text or media is required');
    }
    enforceLimit(messageLimiter, user_id, 'You are sending messages too quickly');
    const message = await sendMessage(user_id, params.conversation_id, text, body.media_id ?? null, null, body.view_once ?? false, body.view_once_text ?? false, body.sticker_id ?? null);

    return reply.status(201).send({ message });
  });

  app.get('/conversations/:conversation_id/messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: conversationIdSchema }).parse(request.params);
    const query = historySchema.parse(request.query);

    await assertParticipant(user_id, params.conversation_id);

    const rows = await withUser(user_id, async (client) => {
      if (query.cursor) {
        const { rowCount } = await client.query(
          'SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2',
          [query.cursor, params.conversation_id],
        );
        if (!rowCount) {
          throw badRequest('cursor is not a message in this conversation');
        }
      }

      // Keyset pagination: newest first, cursor is the last id already shown.
      const { rows } = await client.query(
        `SELECT ${MESSAGE_COLUMNS} FROM messages
         WHERE conversation_id = $1
           AND (
             $2::uuid IS NULL
             OR (created_at, id) < (SELECT created_at, id FROM messages WHERE id = $2)
           )
         ORDER BY created_at DESC, id DESC
         LIMIT $3`,
        [params.conversation_id, query.cursor ?? null, query.limit],
      );
      return rows;
    });

    return reply.send({
      messages: rows.map((row) => serializeMessage(row, user_id)),
      next_cursor: rows.length === query.limit ? rows[rows.length - 1].id : null,
      has_more: rows.length === query.limit,
    });
  });

  app.patch('/conversations/:conversation_id/read', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: conversationIdSchema }).parse(request.params);

    const readAt = await markConversationRead(user_id, params.conversation_id);

    return reply.send({ conversation_id: params.conversation_id, read_at: readAt });
  });

  // A tap on a bot's inline button becomes a callback_query update.
  app.post('/messages/:message_id/callback', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ message_id: messageIdSchema }).parse(request.params);
    const body = z.object({ data: z.string().min(1).max(64) }).parse(request.body);

    const { rows } = await systemPool.query(
      `SELECT m.conversation_id, b.id AS bot_id
       FROM messages m
       JOIN bots b ON b.user_id = m.sender_id
       WHERE m.id = $1 AND m.deleted_at IS NULL`,
      [params.message_id],
    );
    const message = rows[0];
    if (!message) {
      throw badRequest('This message has no bot buttons');
    }

    await assertParticipant(user_id, message.conversation_id);

    const { rows: people } = await systemPool.query(
      'SELECT id, name, username, is_bot FROM users WHERE id = $1',
      [user_id],
    );
    const person = people[0] as
      | { id: string; name: string; username: string | null; is_bot: boolean }
      | undefined;
    if (!person) {
      throw badRequest('This message has no bot buttons');
    }

    const callbackId = await enqueueCallbackQuery(
      message.bot_id,
      message.conversation_id,
      params.message_id,
      person,
      body.data,
    );

    return reply.status(202).send({ callback_query_id: callbackId });
  });

  // Soft delete: the other side still sees "This message was deleted".
  app.delete('/messages/:message_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ message_id: messageIdSchema }).parse(request.params);

    const { rowCount } = await withUser(user_id, (client) =>
      client.query(
        `UPDATE messages SET deleted_at = now()
         WHERE id = $1 AND sender_id = $2 AND deleted_at IS NULL`,
        [params.message_id, user_id],
      ),
    );
    if (!rowCount) {
      // Not mine and not found get the same answer.
      throw notFound('Message not found');
    }

    return reply.send({ message_id: params.message_id, deleted: true });
  });

  // ------------------------------------------------------- view-once media fetch
  app.get('/messages/:message_id/view-once', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ message_id: messageIdSchema }).parse(request.params);

    const { rows } = await systemPool.query(
      `SELECT id, conversation_id, sender_id, media_id, view_once, opened_at
       FROM messages WHERE id = $1`,
      [params.message_id],
    );
    const msg = rows[0];
    if (!msg || !msg.view_once) throw notFound('Message not found');

    await assertParticipant(user_id, msg.conversation_id);

    if (msg.opened_at) throw new HttpError(410, 'GONE', 'This view-once message has already been opened');
    if (!msg.media_id) throw new HttpError(410, 'GONE', 'This view-once message is no longer available');

    const mediaId = msg.media_id as string;
    const { row, data } = await downloadMedia(user_id, mediaId);

    // Atomically stamp opened_at; if a concurrent request won, reject.
    const updated = await withUser(user_id, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE messages SET opened_at = now(), media_id = NULL
         WHERE id = $1 AND opened_at IS NULL`,
        [params.message_id],
      );
      return rowCount;
    });
    if (!updated) throw new HttpError(410, 'GONE', 'This view-once message has already been opened');

    // Best-effort delete of the backing file.
    try {
      await deleteFromChannel(BigInt(row.telegram_message_id));
    } catch {
      // ignore
    }

    emitToUser(msg.sender_id, 'message:opened', {
      message_id: params.message_id,
      conversation_id: msg.conversation_id,
    });

    reply.header('Content-Type', row.mime_type);
    reply.header('Content-Length', data.length);
    reply.header('Content-Disposition', `inline; filename="${sanitizeFileName(row.file_name)}"`);
    return reply.send(data);
  });

  // ------------------------------------------------------- open view-once text
  app.post('/messages/:message_id/open', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ message_id: messageIdSchema }).parse(request.params);
    const { rows } = await systemPool.query(
      `SELECT id, conversation_id, sender_id, text, view_once_text, opened_at FROM messages WHERE id = $1`,
      [params.message_id],
    );
    const msg = rows[0];
    if (!msg || !msg.view_once_text) throw notFound('Message not found');
    await assertParticipant(user_id, msg.conversation_id);
    if (msg.opened_at) throw new HttpError(410, 'GONE', 'Already opened');
    if (msg.sender_id === user_id) {
      // sender can read their own
    }
    const updated = await withUser(user_id, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE messages SET opened_at = now() WHERE id = $1 AND opened_at IS NULL`,
        [params.message_id],
      );
      return rowCount;
    });
    if (!updated) throw new HttpError(410, 'GONE', 'Already opened');
    emitToUser(msg.sender_id, 'message:opened', { message_id: params.message_id, conversation_id: msg.conversation_id });
    return reply.send({ text: msg.text });
  });

  // ------------------------------------------------------- forward message
  app.post('/messages/:message_id/forward', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ message_id: messageIdSchema }).parse(request.params);
    const body = z.object({ conversation_id: conversationIdSchema }).parse(request.body);

    const { rows } = await systemPool.query(
      `SELECT id, conversation_id, sender_id, text, media_id, view_once FROM messages WHERE id = $1`,
      [params.message_id],
    );
    const src = rows[0];
    if (!src) throw notFound('Message not found');
    if (src.view_once || src.view_once_text) throw badRequest('Cannot forward a view-once message');

    await assertParticipant(user_id, body.conversation_id);

    const message = await sendMessage(user_id, body.conversation_id, src.text ?? '', null);
    return reply.status(201).send({ message });
  });
}
