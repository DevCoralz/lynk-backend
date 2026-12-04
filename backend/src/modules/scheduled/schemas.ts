import { z } from 'zod';

export const convIdSchema = z.string().uuid();
export const schedIdSchema = z.string().uuid();

export const conversationIdParamSchema = z.object({ conversation_id: convIdSchema });

export const scheduledIdParamSchema = z.object({ id: schedIdSchema });

export const createScheduledBodySchema = z.object({
  text: z.string().optional(),
  media_id: z.string().uuid().optional(),
  sticker_id: z.string().uuid().optional(),
  view_once: z.boolean().optional(),
  send_at: z.string(),
});

export const updateScheduledBodySchema = z.object({
  text: z.string().optional(),
  send_at: z.string().optional(),
});
