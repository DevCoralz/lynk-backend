import { ERROR_CODES } from '../error-codes.js';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new HttpError(400, ERROR_CODES.BAD_REQUEST, message, details);

export const unauthorized = (message = 'Authentication required') =>
  new HttpError(401, ERROR_CODES.UNAUTHORIZED, message);

export const forbidden = (message = 'You do not have access to this resource') =>
  new HttpError(403, ERROR_CODES.FORBIDDEN, message);

export const notFound = (message = 'Resource not found') =>
  new HttpError(404, ERROR_CODES.NOT_FOUND, message);

export const conflict = (message: string) => new HttpError(409, ERROR_CODES.CONFLICT, message);

export const tooManyRequests = (message: string) =>
  new HttpError(429, ERROR_CODES.TOO_MANY_REQUESTS, message);
