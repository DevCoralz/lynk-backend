import { z } from 'zod';

export const messageIdSchema = z.string().uuid();
export const packIdSchema = z.string().uuid();
export const stickerIdSchema = z.string().uuid();

export const messageIdParamSchema = z.object({ id: messageIdSchema });
export const packIdParamSchema = z.object({ id: packIdSchema });
export const stickerIdParamSchema = z.object({ id: stickerIdSchema });

export const reactBodySchema = z.object({ emoji: z.string().min(1).max(16) });

export const packsQuerySchema = z.object({
  q: z.string().optional(),
  official: z.coerce.boolean().optional(),
});

export const createPackBodySchema = z.object({
  name: z.string().trim().min(1).max(64),
  sticker_media_ids: z.array(z.string().uuid()).default([]),
});
