import type { Server } from 'socket.io';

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
