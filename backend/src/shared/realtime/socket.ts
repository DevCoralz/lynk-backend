import type { FastifyInstance } from 'fastify';
import { Server, type Socket } from 'socket.io';
import { config } from '../config.js';
import { systemPool, withUser } from '../db/pool.js';
import { HttpError } from '../lib/errors.js';
import { verifyAccessToken, type AccessTokenPayload } from '../lib/tokens.js';
import {
  assertParticipant,
  conversationIdsForUser,
  markConversationRead,
  sanitizeText,
  sendMessage,
} from '../../modules/conversations/service.js';
import { enforceLimit, messageLimiter } from '../rate-limit.js';
import { conversationRoom, emitToUser, setRealtime, userRoom } from './hub.js';
import { isOnline, markOffline, markOnline, touchLastSeen } from './presence.js';
import { isBlockedEither } from '../visibility.js';

type SocketData = {
  user: AccessTokenPayload;
  conversationIds: Set<string>;
};

type Ack = (result: unknown) => void;

/** Pulls the access token from handshake auth (preferred) or the Authorization header. */
function handshakeToken(socket: Socket): string | null {
  const authToken = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
  if (typeof authToken === 'string' && authToken.length > 0) return authToken;

  const header = socket.handshake.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

function payloadOf(socket: Socket): SocketData {
  return socket.data as SocketData;
}

/** Does this user still belong to the conversation? Cached for the socket lifetime. */
async function ensureMembership(socket: Socket, conversationId: string): Promise<void> {
  const data = payloadOf(socket);
  if (data.conversationIds.has(conversationId)) return;

  await assertParticipant(data.user.user_id, conversationId);
  data.conversationIds.add(conversationId);
  await socket.join(conversationRoom(conversationId));
}

function errorReply(error: unknown): { ok: false; error: { code: string } } {
  if (error instanceof HttpError) {
    return { ok: false, error: { code: error.code } };
  }
  return { ok: false, error: { code: 'INTERNAL_ERROR' } };
}

export function attachRealtime(app: FastifyInstance): Server {
  const io = new Server(app.server, {
    path: '/socket.io',
    cors: { origin: config.corsOrigins, methods: ['GET', 'POST'] },
  });

  io.use(async (socket, next) => {
    try {
      const token = handshakeToken(socket);
      if (!token) {
        next(new Error('unauthorized'));
        return;
      }

      const user = await verifyAccessToken(token);
      const { rows } = await withUser(user.user_id, (client) =>
        client.query('SELECT profile_setup_completed FROM users WHERE id = $1', [user.user_id]),
      );

      if (!rows[0]) {
        next(new Error('unauthorized'));
        return;
      }
      if (!rows[0].profile_setup_completed) {
        next(new Error('profile_setup_required'));
        return;
      }

      socket.data = { user, conversationIds: new Set<string>() } satisfies SocketData;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const data = payloadOf(socket);
    const userId = data.user.user_id;
    const wasOnline = isOnline(userId);

    markOnline(userId);

    // Rooms load in the background so handlers are registered before any event
    // can arrive; a client that is too quick simply has no rooms yet.
    void (async () => {
      await socket.join(userRoom(userId));
      try {
        for (const conversationId of await conversationIdsForUser(userId)) {
          data.conversationIds.add(conversationId);
          await socket.join(conversationRoom(conversationId));
        }
      } catch (error) {
        app.log.error(error, 'failed to load conversation rooms');
      }

      // Presence goes to the people who share a conversation, not to everyone.
      // Blocked pairs are skipped so presence does not leak block status.
      if (!wasOnline) {
        const targets = new Set<string>();
        for (const conversationId of data.conversationIds) {
          const { rows } = await systemPool.query(
            'SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND deleted_at IS NULL',
            [conversationId],
          );
          for (const row of rows) {
            const targetId = row.user_id as string;
            if (targetId !== userId) targets.add(targetId);
          }
        }
        for (const targetId of targets) {
          if (await isBlockedEither(userId, targetId)) continue;
          emitToUser(targetId, 'user:online', {
            user_id: userId,
            last_seen_at: null,
          });
        }
      }
    })();

    socket.on('message:send', async (payload: unknown, ack?: Ack) => {
      try {
        const body = (payload ?? {}) as {
          conversation_id?: unknown;
          text?: unknown;
          media_id?: unknown;
        };
        const conversationId = String(body.conversation_id ?? '');
        const text = sanitizeText(String(body.text ?? ''));
        const mediaId = body.media_id ? String(body.media_id) : null;
        if (!conversationId) throw new HttpError(400, 'BAD_REQUEST', 'conversation_id is required');
        if (!text && !mediaId)
          throw new HttpError(400, 'BAD_REQUEST', 'text or media_id is required');

        enforceLimit(messageLimiter, userId, 'You are sending messages too quickly');
        const message = await sendMessage(userId, conversationId, text, mediaId);
        ack?.({ ok: true, message });
      } catch (error) {
        ack?.(errorReply(error));
      }
    });

    socket.on('message:read', async (payload: unknown, ack?: Ack) => {
      try {
        const body = (payload ?? {}) as { conversation_id?: unknown };
        const conversationId = String(body.conversation_id ?? '');
        if (!conversationId) throw new HttpError(400, 'BAD_REQUEST', 'conversation_id is required');

        const readAt = await markConversationRead(userId, conversationId);
        ack?.({ ok: true, read_at: readAt });
      } catch (error) {
        ack?.(errorReply(error));
      }
    });

    const setTyping = async (payload: unknown, isTyping: boolean) => {
      const body = (payload ?? {}) as { conversation_id?: unknown };
      const conversationId = String(body.conversation_id ?? '');
      const joined =
        data.conversationIds.has(conversationId) ||
        socket.rooms.has(conversationRoom(conversationId));
      if (!joined) return;

      // Only non-blocked participant(s) should see the indicator.
      const { rows } = await systemPool.query(
        'SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND deleted_at IS NULL',
        [conversationId],
      );
      const targets = new Set<string>(rows.map((row) => row.user_id as string));
      for (const targetId of targets) {
        if (targetId === userId) continue;
        if (await isBlockedEither(userId, targetId)) continue;
        emitToUser(targetId, 'typing', {
          conversation_id: conversationId,
          user_id: userId,
          is_typing: isTyping,
        });
      }
    };

    socket.on('typing:start', (payload: unknown) => setTyping(payload, true));
    socket.on('typing:stop', (payload: unknown) => setTyping(payload, false));

    socket.on('conversation:join', async (payload: unknown, ack?: Ack) => {
      try {
        const body = (payload ?? {}) as { conversation_id?: unknown };
        const conversationId = String(body.conversation_id ?? '');
        await ensureMembership(socket, conversationId);
        ack?.({ ok: true });
      } catch (error) {
        ack?.(errorReply(error));
      }
    });

    socket.on('disconnect', async () => {
      markOffline(userId);

      // Only the last socket for this user marks them offline.
      if (isOnline(userId)) return;

      let lastSeen: Date | null = null;
      try {
        lastSeen = await touchLastSeen(userId);
      } catch (error) {
        app.log.error(error, 'failed to persist last_seen_at');
      }

      const offlineTargets = new Set<string>();
      for (const conversationId of data.conversationIds) {
        const { rows } = await systemPool.query(
          'SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND deleted_at IS NULL',
          [conversationId],
        );
        for (const row of rows) {
          const targetId = row.user_id as string;
          if (targetId !== userId) offlineTargets.add(targetId);
        }
      }
      for (const targetId of offlineTargets) {
        if (await isBlockedEither(userId, targetId)) continue;
        io.to(userRoom(targetId)).emit('user:offline', {
          user_id: userId,
          last_seen_at: lastSeen,
        });
      }
    });
  });

  setRealtime(io);
  return io;
}
