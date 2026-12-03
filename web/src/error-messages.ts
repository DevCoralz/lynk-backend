import { ERROR_CODES } from './error-codes';

// Frontend-owned copy for each backend error code. Backend never sends text.
export const ERROR_MESSAGES: Record<string, string> = {
  [ERROR_CODES.BAD_REQUEST]: 'That request looks invalid. Please check and try again.',
  [ERROR_CODES.UNAUTHORIZED]: 'Please sign in to continue.',
  [ERROR_CODES.FORBIDDEN]: 'You don’t have access to that.',
  [ERROR_CODES.NOT_FOUND]: 'That couldn’t be found.',
  [ERROR_CODES.CONFLICT]: 'That conflicts with something that already exists.',
  [ERROR_CODES.TOO_MANY_REQUESTS]: 'Too many requests. Please wait a moment and try again.',
  [ERROR_CODES.INTERNAL_ERROR]: 'Something went wrong on our end. Please try again.',
  [ERROR_CODES.VALIDATION_ERROR]: 'Please check the highlighted fields.',
  [ERROR_CODES.PROFILE_SETUP_REQUIRED]: 'Finish setting up your profile to continue.',
  [ERROR_CODES.USERNAME_CHANGE_COOLDOWN]: 'You can only change your username once every 30 days.',
  [ERROR_CODES.MEDIA_NOT_FOUND]: 'That media is no longer available.',
  [ERROR_CODES.TELEGRAM_NOT_CONFIGURED]: 'Media storage isn’t configured right now.',
  [ERROR_CODES.TELEGRAM_NOT_AUTHORIZED]: 'Media storage isn’t available right now.',
  [ERROR_CODES.GONE]: 'That’s no longer available.',
  [ERROR_CODES.ERROR]: 'Something went wrong. Please try again.',
};

export function messageForCode(code: string | undefined): string {
  if (code && ERROR_MESSAGES[code]) return ERROR_MESSAGES[code];
  return 'Something went wrong. Please try again.';
}