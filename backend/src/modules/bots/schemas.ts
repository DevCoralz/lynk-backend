import { z } from 'zod';
import { isValidBotUsername } from './service.js';

export const botIdSchema = z.string().uuid('Not a valid bot id');

export const botIdParamSchema = z.object({ bot_id: botIdSchema });

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(30)
  .refine(isValidBotUsername, 'Bot usernames use a-z, 0-9 and _ and must end with "bot"');

export const createBotBodySchema = z.object({
  username: usernameSchema,
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(64),
  description: z.string().trim().max(512).nullable().optional(),
});

export const patchBotBodySchema = z
  .object({
    name: z.string().trim().min(2).max(64).optional(),
    description: z.string().trim().max(512).nullable().optional(),
    commands: z.unknown().optional(),
    webhookUrl: z.string().trim().max(2048).nullable().optional(),
    webhookSecret: z.string().trim().max(256).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export const sendMediaBodySchema = z.object({
  chat_id: z.union([z.string(), z.number()]),
  media_id: z.string().uuid('media_id must be a media id'),
  caption: z.string().max(5000).optional(),
  reply_markup: z.unknown().optional(),
});

export const getUpdatesBodySchema = z.object({
  offset: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  timeout: z.coerce.number().int().min(0).max(25).default(0),
  allowed_updates: z.array(z.string()).optional(),
});

export const setWebhookBodySchema = z.object({
  url: z.string().min(1, 'url is required').max(2048),
  secret_token: z.string().max(256).optional(),
  drop_pending_updates: z.coerce.boolean().optional(),
});

export const deleteWebhookBodySchema = z.object({
  drop_pending_updates: z.coerce.boolean().optional(),
});

export const sendMessageBodySchema = z.object({
  chat_id: z.union([z.string(), z.number()]),
  text: z.string().min(1, 'text is required').max(5000),
  reply_markup: z.unknown().optional(),
  disable_notification: z.coerce.boolean().optional(),
});

export const editMessageTextBodySchema = z.object({
  chat_id: z.union([z.string(), z.number()]),
  message_id: z.string().uuid('message_id must be a message id'),
  text: z.string().max(5000),
  reply_markup: z.unknown().optional(),
});

export const deleteMessageBodySchema = z.object({
  chat_id: z.union([z.string(), z.number()]),
  message_id: z.string().uuid('message_id must be a message id'),
});

export const sendChatActionBodySchema = z.object({
  chat_id: z.union([z.string(), z.number()]),
  action: z.string().default('typing'),
});

export const getChatBodySchema = z.object({
  chat_id: z.union([z.string(), z.number()]),
});

export const answerCallbackQueryBodySchema = z.object({
  callback_query_id: z.string().uuid('callback_query_id is required'),
  text: z.string().max(200).optional(),
  show_alert: z.coerce.boolean().optional(),
});

export const setMyCommandsBodySchema = z.object({ commands: z.unknown() });

export const getFileBodySchema = z.object({
  media_id: z.string().uuid('media_id is required'),
});
