import { z } from 'zod';

export const deviceInfoSchema = z
  .enum(['web', 'ios', 'android', 'desktop', 'other'])
  .default('web');

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters'); // bcrypt's limit

/** The handle chosen after the code is verified. Uniqueness is case-insensitive. */
export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(20, 'Username must be at most 20 characters')
  .regex(/^[A-Za-z0-9_]+$/, 'Usernames use letters, numbers and underscores');

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
  password: passwordSchema,
  deviceInfo: deviceInfoSchema.optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
  password: z.string().min(1, 'Password is required').max(72),
  deviceInfo: deviceInfoSchema.optional(),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(10).optional(),
  deviceInfo: deviceInfoSchema.optional(),
});

export const logoutSchema = z.object({
  refreshToken: z.string().min(10).optional(),
});

export const forgotPasswordSchema = z
  .object({
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320).optional(),
    phone: z.string().trim().max(32).optional(),
  })
  .refine((v) => Boolean(v.email || v.phone), 'email or phone is required');

export const resetPasswordSchema = z.object({
  token: z.string().min(10, 'token is required'),
  password: passwordSchema,
});

export const verifyEmailSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Code must be 6 digits'),
});

// ---------------------------------------------------------------- OTP auth

export const otpStartSchema = z.object({
  identifier: z.string().trim().min(3).max(320),
  type: z.enum(['email', 'phone']).optional(),
});

export const otpVerifySchema = z.object({
  challenge_id: z.string().uuid(),
  code: z.string().length(6),
});

export const otpCompleteSchema = z.object({
  ticket: z.string().uuid(),
  /** Required for a new account; ignored when the ticket belongs to an existing one. */
  username: usernameSchema.optional(),
  password: z.string().min(8).max(72).optional(),
  name: z.string().min(1).max(100).optional(),
});
