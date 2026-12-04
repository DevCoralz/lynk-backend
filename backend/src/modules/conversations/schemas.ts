import { z } from 'zod';

export const messageTextSchema = z
  .string({ required_error: 'text is required' })
  .max(5000, 'Messages are limited to 5,000 characters');

export const conversationIdSchema = z.string().uuid('Not a valid conversation id');
export const messageIdSchema = z.string().uuid('Not a valid message id');

export const createSchema = z.object({
  other_user_id: z.string().uuid('other_user_id must be a user id'),
});

export const messageSchema = z.object({
  text: messageTextSchema.optional().default(''),
  media_id: z.string().uuid('Invalid media id').optional(),
  sticker_id: z.string().uuid('Invalid sticker id').optional(),
  view_once: z.boolean().optional().default(false),
  view_once_text: z.boolean().optional().default(false),
});

export const historySchema = z.object({
  cursor: z.string().uuid('cursor must be a message id').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

export const conversationIdParamSchema = z.object({
  conversation_id: conversationIdSchema,
});

export const messageIdParamSchema = z.object({
  message_id: messageIdSchema,
});

export const callbackBodySchema = z.object({
  data: z.string().min(1).max(64),
});

export const forwardMessageBodySchema = z.object({
  conversation_id: conversationIdSchema,
});
