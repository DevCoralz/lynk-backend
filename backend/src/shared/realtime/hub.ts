import type { Server } from 'socket.io';
import { systemPool } from '../db/pool.js';
import { isBlockedEither } from '../visibility.js';

/**
 * Holds the Socket.IO server so REST routes can broadcast without importing
 * the socket module (which would create a cycle).
 */
let io: Server | null = null;

export function setRealtime(server: Server): void {
  io = server;
}

export function realtime(): Server | null {
  return io;
}

export function conversationRoom(conversationId: string): string {
  return `conversation:${conversationId}`;
}

export function userRoom(userId: string): string {
  return `user:${userId}`;
}

/** Sends an event to everyone currently in a conversation room. */
export function emitToConversation(conversationId: string, event: string, payload: unknown): void {
  io?.to(conversationRoom(conversationId)).emit(event, payload);
}

/** Sends a presence-style event to one user's sockets. */
export function emitToUser(userId: string, event: string, payload: unknown): void {
  io?.to(userRoom(userId)).emit(event, payload);
}

/**
 * Broadcasts to the non-blocked participants of a conversation. Blocked pairs
 * are skipped so presence/read/typing side channels do not leak block status.
 * The actor (when supplied) still receives its own event.
 */
export async function emitToConversationParticipants(
  conversationId: string,
  event: string,
  payload: unknown,
  actorId?: string,
): Promise<void> {
  const { rows } = await systemPool.query(
    'SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND deleted_at IS NULL',
    [conversationId],
  );
  const targets = new Set<string>(rows.map((row) => row.user_id as string));
  for (const targetId of targets) {
    if (actorId && targetId !== actorId) {
      if (await isBlockedEither(actorId, targetId)) continue;
    }
    io?.to(userRoom(targetId)).emit(event, payload);
  }
}
