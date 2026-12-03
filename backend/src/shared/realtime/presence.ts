import { withUser } from '../db/pool.js';

/**
 * In-process presence: how many sockets each user currently has open. The
 * socket layer updates the database last_seen_at on the final disconnect.
 */
const connections = new Map<string, number>();

export function markOnline(userId: string): void {
  connections.set(userId, (connections.get(userId) ?? 0) + 1);
}

export function markOffline(userId: string): void {
  const count = (connections.get(userId) ?? 1) - 1;
  if (count > 0) {
    connections.set(userId, count);
    return;
  }
  connections.delete(userId);
}

export function isOnline(userId: string): boolean {
  return connections.has(userId);
}

/** Persists presence for the conversation list and public profiles. */
export async function touchLastSeen(userId: string): Promise<Date | null> {
  const { rows } = await withUser(userId, (client) =>
    client.query(
      'UPDATE users SET last_seen_at = now() WHERE id = $1 RETURNING last_seen_at',
      [userId],
    ),
  );
  return (rows[0]?.last_seen_at as Date | undefined) ?? null;
}

export async function lastSeenAt(userId: string): Promise<Date | null> {
  const { rows } = await withUser(userId, (client) =>
    client.query('SELECT last_seen_at FROM users WHERE id = $1', [userId]),
  );
  return (rows[0]?.last_seen_at as Date | undefined) ?? null;
}
