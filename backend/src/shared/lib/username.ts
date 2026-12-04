import { z } from 'zod';

/** Names we keep for the platform itself. */
export const RESERVED_USERNAMES = new Set(['admin', 'lynkchat', 'support', 'help', 'system']);

/**
 * Username rules: 3-30 chars, lowercase letters/digits/dot/underscore,
 * no leading or trailing dot/underscore, and not reserved. Input is normalised
 * to lowercase before every check so uniqueness is case-insensitive.
 */
export const usernameSchema = z
  .string({ required_error: 'username is required' })
  .trim()
  .toLowerCase()
  .min(3, 'Username must be at least 3 characters')
  .max(30, 'Username must be at most 30 characters')
  .regex(/^[a-z0-9._]+$/, 'Use only lowercase letters, numbers, dots and underscores')
  .refine(
    (value) => !/^[._]|[._]$/.test(value),
    'Username cannot start or end with a dot or underscore',
  )
  .refine((value) => !RESERVED_USERNAMES.has(value), 'That username is reserved');

/** Minimum age for an account, in years. */
export const MINIMUM_AGE = 13;

/** Calendar age in whole years, UTC based so the result is timezone independent. */
export function ageFromDateOfBirth(dateOfBirth: string): number {
  const birth = new Date(`${dateOfBirth}T00:00:00Z`);
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - birth.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < birth.getUTCDate())) {
    age -= 1;
  }
  return age;
}

/** ISO date (YYYY-MM-DD) that is a real date, not in the future, and old enough. */
export const dateOfBirthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'Enter a valid date')
  .refine(
    (value) => new Date(`${value}T00:00:00Z`).getTime() <= Date.now(),
    'Date of birth cannot be in the future',
  )
  .refine(
    (value) => ageFromDateOfBirth(value) >= MINIMUM_AGE,
    `You must be at least ${MINIMUM_AGE} years old to use Lynk`,
  );

/** Profile pictures are https links in Phase 2; uploads arrive in Phase 3. */
export const profilePicSchema = z
  .string()
  .trim()
  .max(2048, 'Profile picture URL is too long')
  .url('Enter a valid URL')
  .refine((value) => value.startsWith('https://'), 'Profile picture must be an https:// URL');

export function isUsernameTakenError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === '23505' &&
    String((error as { constraint?: string }).constraint ?? '').includes('username')
  );
}
