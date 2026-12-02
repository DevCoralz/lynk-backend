import type { FastifyReply, FastifyRequest } from 'fastify';
import { unauthorized, forbidden } from '../lib/errors.js';
import { verifyAccessToken, type AccessTokenPayload, type Role } from '../lib/tokens.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AccessTokenPayload;
  }
}

/**
 * Verifies `Authorization: Bearer <access_token>`.
 * Missing / malformed / expired / badly signed tokens all end in 401.
 */
export async function authMiddleware(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  if (!header) {
    throw unauthorized('Missing Authorization header');
  }

  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw unauthorized('Authorization header must be: Bearer <access_token>');
  }

  try {
    request.user = await verifyAccessToken(token);
  } catch {
    throw unauthorized('Invalid or expired access token');
  }
}

/** 403 unless the authenticated user holds one of the given roles. */
export function requireRole(...roles: Role[]) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    if (!request.user) {
      throw unauthorized();
    }
    if (!roles.includes(request.user.role)) {
      throw forbidden(`This endpoint requires role: ${roles.join(' or ')}`);
    }
  };
}

export function currentUser(request: FastifyRequest): AccessTokenPayload {
  if (!request.user) {
    throw unauthorized();
  }
  return request.user;
}
