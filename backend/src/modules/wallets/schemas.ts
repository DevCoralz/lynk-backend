import { z } from 'zod';

export const walletIdSchema = z.string().uuid('Not a valid wallet id');
export const userIdSchema = z.string().uuid('Not a valid user id');

export const walletIdParamSchema = z.object({ id: walletIdSchema });
export const userIdParamSchema = z.object({ user_id: userIdSchema });

export const createWalletBodySchema = z.object({ chain: z.string().trim().min(1) });

export const transactionsQuerySchema = z.object({
  asset: z.string().optional(),
  direction: z.enum(['in', 'out']).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const estimateFeeBodySchema = z.object({
  asset: z.string().optional(),
  to: z.string().optional(),
  amount: z.number().optional(),
});

export const rateQuerySchema = z.object({ asset: z.string(), fiat: z.string() });

export const sendBodySchema = z.object({
  to: z.string().trim().min(1),
  asset: z.string().trim().min(1),
  amount: z.number(),
  pin: z.string().optional(),
  idempotency_key: z.string().trim().min(1).max(128).optional(),
});

export const attachPaymentBodySchema = z.object({
  conversation_id: z.string().uuid(),
  wallet_transaction_id: z.string().uuid(),
});

export const pinBodySchema = z.object({ pin: z.string().min(4).max(16) });

export const freezeBodySchema = z.object({
  frozen: z.boolean(),
  reason: z.string().optional(),
});

export const chainParamSchema = z.object({ chain: z.string() });
