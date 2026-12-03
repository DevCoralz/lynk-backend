import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { config } from '../../shared/config.js';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { HttpError, badRequest, notFound } from '../../shared/lib/errors.js';
import { emitToConversation } from '../../shared/realtime/hub.js';
import {
  findBotByToken,
  isValidWebhookUrl,
  normalizeCommands,
  normalizeReplyMarkup,
  type BotRow,
} from './service.js';
import {
  answerCallbackQuery,
  clearWebhook,
  dropPendingUpdates,
  getUpdates,
  pendingUpdateCount,
  setBotCommands,
  setWebhook,
} from './updates.js';
import { serializeMessage, sendMessage, type MessageRow } from '../../modules/conversations/service.js';
import { downloadMedia, uploadMedia, isAllowedMime, sanitizeFileName } from '../../modules/media/service.js';
import { isTelegramConfigured } from '../../services/telegram.js';
import { botApiLimiter, enforceLimit, uploadLimiter } from '../../services/rate-limit.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MESSAGE_COLUMNS =
  'id, conversation_id, sender_id, text, media_id, sticker_id, view_once, view_once_text, opened_at, created_at, deleted_at, reply_markup';

function botError(status: number, description: string) {
  return { ok: false as const, error_code: status, description };
}

/** chat_id accepts a conversation id, a user id or @username. */
async function resolveChat(bot: BotRow, raw: unknown): Promise<string> {
  const chatId = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!chatId) throw badRequest('chat_id is required');

  if (UUID_RE.test(chatId)) {
    const { rowCount } = await systemPool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [chatId, bot.user_id],
    );
    if (rowCount) return chatId;
  }

  const handle = chatId.startsWith('@') ? chatId.slice(1).toLowerCase() : chatId;
  if (!UUID_RE.test(chatId) && !handle) throw notFound('Chat not found');

  const { rows: people } = UUID_RE.test(handle)
    ? await systemPool.query('SELECT id FROM users WHERE id = $1', [handle])
    : await systemPool.query('SELECT id FROM users WHERE lower(username) = $1', [handle]);
  const personId = people[0]?.id as string | undefined;
  if (!personId) throw notFound('Chat not found');

  const { rows } = await systemPool.query(
    `SELECT c.id FROM conversations c
     JOIN conversation_participants a ON a.conversation_id = c.id AND a.user_id = $1
     JOIN conversation_participants b ON b.conversation_id = c.id AND b.user_id = $2
     WHERE c.type = 'direct'
     LIMIT 1`,
    [bot.user_id, personId],
  );
  const conversationId = rows[0]?.id as string | undefined;
  if (!conversationId) throw notFound('Chat not found');
  return conversationId;
}

type SerializedMessage = {
  message_id: string;
  conversation_id: string;
  text: string | null;
  media_id: string | null;
  created_at: Date | string;
  reply_markup: unknown;
};

function botMessage(bot: BotRow, message: SerializedMessage) {
  return {
    message_id: message.message_id,
    date: Math.floor(new Date(message.created_at).getTime() / 1000),
    chat: { id: message.conversation_id, type: 'private' },
    from: { id: bot.user_id, is_bot: true, first_name: bot.name, username: bot.username },
    text: message.text,
    ...(message.media_id ? { media_id: message.media_id } : {}),
    ...(message.reply_markup ? { reply_markup: message.reply_markup } : {}),
  };
}

async function sendMedia(
  bot: BotRow,
  payload: Record<string, unknown>,
  kind: string,
): Promise<unknown> {
  const body = z
    .object({
      chat_id: z.union([z.string(), z.number()]),
      media_id: z.string().uuid('media_id must be a media id'),
      caption: z.string().max(5000).optional(),
      reply_markup: z.unknown().optional(),
    })
    .parse(payload);

  const { rows } = await systemPool.query(
    'SELECT mime_type FROM media WHERE id = $1 AND uploader_id = $2',
    [body.media_id, bot.user_id],
  );
  const mime = rows[0]?.mime_type as string | undefined;
  if (!mime) throw notFound('Media not found');
  if (!mime.startsWith(`${kind}/`)) throw badRequest(`That media is not a ${kind}`);

  const conversationId = await resolveChat(bot, body.chat_id);
  const markup = normalizeReplyMarkup(body.reply_markup);
  const message = await sendMessage(
    bot.user_id,
    conversationId,
    body.caption ?? '',
    body.media_id,
    markup,
  );
  return botMessage(bot, message);
}

type Handler = (bot: BotRow, payload: Record<string, unknown>) => Promise<unknown>;

const handlers: Record<string, Handler> = {
  getMe: async (bot) => ({
    id: bot.id,
    is_bot: true,
    first_name: bot.name,
    username: bot.username,
  }),

  getUpdates: async (bot, payload) => {
    const body = z
      .object({
        offset: z.coerce.number().int().min(0).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(100),
        timeout: z.coerce.number().int().min(0).max(25).default(0),
        allowed_updates: z.array(z.string()).optional(),
      })
      .parse(payload);

    return getUpdates(
      bot.id,
      body.offset ?? null,
      body.limit,
      body.timeout,
      body.allowed_updates ?? [],
    );
  },

  setWebhook: async (bot, payload) => {
    const body = z
      .object({
        url: z.string().min(1, 'url is required').max(2048),
        secret_token: z.string().max(256).optional(),
        drop_pending_updates: z.coerce.boolean().optional(),
      })
      .parse(payload);

    if (!(await isValidWebhookUrl(body.url))) {
      throw badRequest('Webhooks need an https URL (http is allowed on localhost)');
    }

    if (body.drop_pending_updates) await dropPendingUpdates(bot.id);
    await setWebhook(bot.id, body.url, body.secret_token ?? null);
    return true;
  },

  deleteWebhook: async (bot, payload) => {
    const body = z.object({ drop_pending_updates: z.coerce.boolean().optional() }).parse(payload);
    if (body.drop_pending_updates) await dropPendingUpdates(bot.id);
    await clearWebhook(bot.id);
    return true;
  },

  getWebhookInfo: async (bot) => {
    const { rows } = await systemPool.query(
      'SELECT webhook_url, last_error_message, last_error_at FROM bots WHERE id = $1',
      [bot.id],
    );
    const row = rows[0] ?? {};
    return {
      url: row.webhook_url ?? '',
      has_custom_certificate: false,
      pending_update_count: await pendingUpdateCount(bot.id),
      ...(row.last_error_at
        ? {
            last_error_date: Math.floor(new Date(row.last_error_at).getTime() / 1000),
            last_error_message: row.last_error_message ?? '',
          }
        : {}),
    };
  },

  sendMessage: async (bot, payload) => {
    const body = z
      .object({
        chat_id: z.union([z.string(), z.number()]),
        text: z.string().min(1, 'text is required').max(5000),
        reply_markup: z.unknown().optional(),
        disable_notification: z.coerce.boolean().optional(),
      })
      .parse(payload);

    const conversationId = await resolveChat(bot, body.chat_id);
    const markup = normalizeReplyMarkup(body.reply_markup);
    const message = await sendMessage(bot.user_id, conversationId, body.text, null, markup);
    return botMessage(bot, message);
  },

  editMessageText: async (bot, payload) => {
    const body = z
      .object({
        chat_id: z.union([z.string(), z.number()]),
        message_id: z.string().uuid('message_id must be a message id'),
        text: z.string().max(5000),
        reply_markup: z.unknown().optional(),
      })
      .parse(payload);

    const conversationId = await resolveChat(bot, body.chat_id);
    const markup = normalizeReplyMarkup(body.reply_markup);

    const { rows } = await withUser(bot.user_id, (client) =>
      client.query(
        `UPDATE messages
         SET text = $3, reply_markup = $4, updated_at = now()
         WHERE id = $1 AND conversation_id = $2 AND sender_id = $5
         RETURNING ${MESSAGE_COLUMNS}`,
        [body.message_id, conversationId, body.text, markup, bot.user_id],
      ),
    );
    if (!rows[0]) throw notFound('Message not found');

    const message = serializeMessage(rows[0] as MessageRow);
    emitToConversation(conversationId, 'message:updated', message);
    return botMessage(bot, message);
  },

  deleteMessage: async (bot, payload) => {
    const body = z
      .object({
        chat_id: z.union([z.string(), z.number()]),
        message_id: z.string().uuid('message_id must be a message id'),
      })
      .parse(payload);

    const conversationId = await resolveChat(bot, body.chat_id);
    const { rowCount } = await withUser(bot.user_id, (client) =>
      client.query(
        `UPDATE messages SET deleted_at = now()
         WHERE id = $1 AND conversation_id = $2 AND sender_id = $3 AND deleted_at IS NULL`,
        [body.message_id, conversationId, bot.user_id],
      ),
    );
    if (!rowCount) throw notFound('Message not found');

    emitToConversation(conversationId, 'message:deleted', {
      conversation_id: conversationId,
      message_id: body.message_id,
    });
    return true;
  },

  sendChatAction: async (bot, payload) => {
    const body = z
      .object({
        chat_id: z.union([z.string(), z.number()]),
        action: z.string().default('typing'),
      })
      .parse(payload);

    const conversationId = await resolveChat(bot, body.chat_id);
    emitToConversation(conversationId, 'typing', {
      conversation_id: conversationId,
      user_id: bot.user_id,
      is_typing: body.action === 'typing',
    });
    return true;
  },

  getChat: async (bot, payload) => {
    const body = z.object({ chat_id: z.union([z.string(), z.number()]) }).parse(payload);
    const conversationId = await resolveChat(bot, body.chat_id);

    const { rows } = await systemPool.query(
      `SELECT u.id, u.username, u.name, u.is_bot
       FROM conversation_participants p
       JOIN users u ON u.id = p.user_id
       WHERE p.conversation_id = $1 AND u.id <> $2
       LIMIT 1`,
      [conversationId, bot.user_id],
    );
    const other = rows[0];
    if (!other) throw notFound('Chat not found');

    return {
      id: conversationId,
      type: 'private',
      first_name: other.name,
      username: other.username,
      is_bot: Boolean(other.is_bot),
      participants_count: 2,
    };
  },

  answerCallbackQuery: async (bot, payload) => {
    const body = z
      .object({
        callback_query_id: z.string().uuid('callback_query_id is required'),
        text: z.string().max(200).optional(),
        show_alert: z.coerce.boolean().optional(),
      })
      .parse(payload);

    await answerCallbackQuery(bot.id, body.callback_query_id, body.text ?? null, Boolean(body.show_alert));
    return true;
  },

  setMyCommands: async (bot, payload) => {
    const body = z.object({ commands: z.unknown() }).parse(payload);
    await setBotCommands(bot.id, normalizeCommands(body.commands));
    return true;
  },

  getMyCommands: async (bot) => bot.commands,

  deleteMyCommands: async (bot) => {
    await setBotCommands(bot.id, []);
    return true;
  },

  sendPhoto: (bot, payload) => sendMedia(bot, payload, 'image'),
  sendVideo: (bot, payload) => sendMedia(bot, payload, 'video'),
  sendAudio: (bot, payload) => sendMedia(bot, payload, 'audio'),
  sendDocument: (bot, payload) => sendMedia(bot, payload, 'document'),

  getFile: async (bot, payload) => {
    const body = z.object({ media_id: z.string().uuid('media_id is required') }).parse(payload);

    const { rows } = await systemPool.query(
      `SELECT m.id, m.file_name, m.mime_type, m.size_bytes, m.kind
       FROM media m
       WHERE m.id = $1
         AND (
           m.uploader_id = $2
           OR EXISTS (
             SELECT 1 FROM messages msg
             JOIN conversation_participants cp ON cp.conversation_id = msg.conversation_id
             WHERE msg.media_id = m.id AND cp.user_id = $2
           )
         )`,
      [body.media_id, bot.user_id],
    );
    const row = rows[0];
    if (!row) throw notFound('Media not found');

    return {
      file_id: row.id,
      file_name: row.file_name,
      mime_type: row.mime_type,
      size_bytes: row.size_bytes,
      kind: row.kind,
    };
  },
};

async function dispatch(request: FastifyRequest, reply: FastifyReply) {
  const { token, method } = request.params as { token: string; method: string };

  const bot = await findBotByToken(token);
  if (!bot) return reply.status(401).send(botError(401, 'Unauthorized'));

  const handler = handlers[method];
  if (!handler) {
    return reply.status(404).send(botError(404, 'Not Found: unknown Bot API method'));
  }

  const query = { ...(request.query as Record<string, unknown>) };
  const body =
    request.body && typeof request.body === 'object'
      ? (request.body as Record<string, unknown>)
      : {};
  const payload = { ...query, ...body };

  try {
    enforceLimit(botApiLimiter, bot.id, 'Too many requests. Slow down.');
    const result = await handler(bot, payload);
    return reply.send({ ok: true, result });
  } catch (error) {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send(botError(error.statusCode, error.message));
    }
    if (error instanceof ZodError) {
      return reply
        .status(400)
        .send(botError(400, error.issues[0]?.message ?? 'Bad Request: invalid parameters'));
    }
    request.log.error({ err: error, method, bot: bot.id }, 'bot api failed');
    return reply.status(500).send(botError(500, 'Internal Server Error'));
  }
}

export async function botApiRoutes(app: FastifyInstance): Promise<void> {
  // Upload a file for the bot; the id is then used by sendPhoto and friends.
  app.post('/bot/:token/upload', async (request, reply) => {
    const { token } = request.params as { token: string };
    const bot = await findBotByToken(token);
    if (!bot) return reply.status(401).send(botError(401, 'Unauthorized'));

    try {
      if (!isTelegramConfigured()) {
        return reply.status(503).send(botError(503, 'Media storage is not configured'));
      }

      enforceLimit(uploadLimiter, bot.id, 'You are uploading files too quickly');

      const file = await request.file();
      if (!file) throw badRequest('No file provided');
      if (!isAllowedMime(file.mimetype)) throw badRequest('Unsupported file type');

      const chunks: Buffer[] = [];
      for await (const chunk of file.file) chunks.push(chunk);
      const data = Buffer.concat(chunks);

      if (!data.length) throw badRequest('File is empty');
      if (data.length > config.mediaMaxBytes) throw badRequest('File exceeds size limit');

      const media = await uploadMedia(
        bot.user_id,
        data,
        file.filename || 'upload',
        file.mimetype,
      );

      return reply.status(201).send({
        ok: true,
        result: {
          media_id: media.id,
          file_name: media.file_name,
          mime_type: media.mime_type,
          size_bytes: media.size_bytes,
          kind: media.kind,
        },
      });
    } catch (error) {
      if (error instanceof HttpError) {
        return reply.status(error.statusCode).send(botError(error.statusCode, error.message));
      }
      request.log.error({ err: error }, 'bot upload failed');
      return reply.status(500).send(botError(500, 'Internal Server Error'));
    }
  });

  // Download bytes the bot can see: its own uploads and media in its chats.
  app.get('/bot/:token/file/:media_id', async (request, reply) => {
    const { token, media_id: mediaId } = request.params as {
      token: string;
      media_id: string;
    };
    const bot = await findBotByToken(token);
    if (!bot) return reply.status(401).send(botError(401, 'Unauthorized'));

    try {
      const { row, data } = await downloadMedia(bot.user_id, mediaId);
      reply.header('Content-Type', row.mime_type);
      reply.header('Content-Length', data.length);
      reply.header('Content-Disposition', `inline; filename="${sanitizeFileName(row.file_name)}"`);
      return reply.send(data);
    } catch (error) {
      if (error instanceof HttpError) {
        return reply.status(error.statusCode).send(botError(error.statusCode, error.message));
      }
      request.log.error({ err: error }, 'bot file download failed');
      return reply.status(500).send(botError(500, 'Internal Server Error'));
    }
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/bot/:token/:method',
    handler: dispatch,
  });
}
