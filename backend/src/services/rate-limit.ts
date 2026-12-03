import { HttpError } from '../shared/lib/errors.js';
import { createLimiter } from '../shared/lib/limiter.js';

/** Message sending: 30 per minute with a 1 per second burst guard. */
export const messageLimiter = createLimiter({ limit: 30, windowMs: 60_000, minIntervalMs: 1000 });

/** Discovery queries: 30 per minute per user. */
export const searchLimiter = createLimiter({ limit: 30, windowMs: 60_000 });

/** Opening a conversation: 10 per minute per user. */
export const conversationLimiter = createLimiter({ limit: 10, windowMs: 60_000 });

/** Live username checks while typing. */
export const usernameCheckLimiter = createLimiter({ limit: 30, windowMs: 60_000 });

/** Media uploads: 10 per minute, at most one every 3 seconds. */
export const uploadLimiter = createLimiter({ limit: 10, windowMs: 60_000, minIntervalMs: 3000 });

/** Bot API calls: 120 per minute per bot. */
export const botApiLimiter = createLimiter({ limit: 120, windowMs: 60_000 });

/** Creating bots: 5 per hour per user. */
export const botCreateLimiter = createLimiter({ limit: 5, windowMs: 3_600_000 });

/** Wallet sends: 10 per hour per wallet. */
export const walletSendLimiter = createLimiter({ limit: 10, windowMs: 3_600_000 });

export function enforceLimit(check: (key: string) => boolean, key: string, message: string): void {
  if (!check(key)) {
    throw new HttpError(429, 'TOO_MANY_REQUESTS', message);
  }
}
