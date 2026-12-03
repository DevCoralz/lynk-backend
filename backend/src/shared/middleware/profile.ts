import type { FastifyReply, FastifyRequest } from 'fastify';
import { withUser } from '../db/pool.js';
import { HttpError, unauthorized } from '../lib/errors.js';
import { ERROR_CODES } from '../error-codes.js';
import { currentUser } from './auth.js';

/**
 * Chat and discovery stay closed until the account has a username and a date
 * of birth. The flag is read from the database because tokens outlive setup.
 */
export async function requireProfileSetup(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const { user_id } = currentUser(request);

  const { rows } = await withUser(user_id, (client) =>
    client.query('SELECT profile_setup_completed FROM users WHERE id = $1', [user_id]),
  );

  if (!rows[0]) {
    throw unauthorized('Account no longer exists');
  }

  if (!rows[0].profile_setup_completed) {
    throw new HttpError(
      403,
      ERROR_CODES.PROFILE_SETUP_REQUIRED,
      'Complete your profile before using chat or discovery',
    );
  }
}
