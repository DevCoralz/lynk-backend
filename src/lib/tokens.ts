import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.js';

export type Role = 'user' | 'admin';

export type AccessTokenPayload = {
  user_id: string;
  email: string;
  role: Role;
  email_verified: boolean;
};

const secret = new TextEncoder().encode(config.jwt.secret);

export function signAccessToken(payload: AccessTokenPayload): Promise<string> {
  return new SignJWT({
    user_id: payload.user_id,
    email: payload.email,
    role: payload.role,
    email_verified: payload.email_verified,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(payload.user_id)
    .setIssuer(config.jwt.issuer)
    .setAudience(config.jwt.audience)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(config.jwt.accessTtl)
    .sign(secret);
}

/**
 * Verifies signature, issuer, audience and expiry.
 * Throws whatever jose throws; the auth middleware maps it to 401.
 */
export async function verifyAccessToken(token: string): Promise<AccessTokenPayload> {
  const { payload } = await jwtVerify(token, secret, {
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    algorithms: ['HS256'],
  });

  const userId = typeof payload.user_id === 'string' ? payload.user_id : payload.sub;
  if (!userId || typeof payload.email !== 'string') {
    throw new Error('Malformed token payload');
  }

  const role: Role = payload.role === 'admin' ? 'admin' : 'user';

  return {
    user_id: userId,
    email: payload.email,
    role,
    email_verified: payload.email_verified === true,
  };
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hashEquals(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

/** Opaque refresh token: only its SHA-256 hash is persisted. */
export function createRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token) };
}

export function createResetToken(): { token: string; hash: string } {
  return createRefreshToken();
}

/** 6-digit numeric code for email verification. */
export function createVerificationCode(): { code: string; hash: string } {
  const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  return { code, hash: sha256(code) };
}

export function refreshTokenExpiry(): Date {
  return new Date(Date.now() + config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000);
}
