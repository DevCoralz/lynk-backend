import { z } from 'zod';

export const idSchema = z.string().uuid();

export const conversationIdParamSchema = z.object({ conversation_id: idSchema });

export const conversationAndUserParamSchema = z.object({
  conversation_id: idSchema,
  user_id: z.string().uuid(),
});

export const conversationAndRequestParamSchema = z.object({
  conversation_id: idSchema,
  request_id: z.string().uuid(),
});

export const codeParamSchema = z.object({ code: z.string() });

export const createGroupBodySchema = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(512).optional(),
  member_ids: z.array(z.string().uuid()).default([]),
  is_public: z.boolean().default(false),
});

export const updateGroupBodySchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(512).nullable().optional(),
  is_public: z.boolean().optional(),
});

export const addMemberBodySchema = z.object({
  user_id: z.string().uuid(),
  role: z.enum(['member', 'admin']).default('member'),
});

export const roleBodySchema = z.object({ role: z.enum(['member', 'admin']) });

export const transferOwnershipBodySchema = z.object({ user_id: z.string().uuid() });

export const avatarBodySchema = z.object({ media_id: z.string().uuid() });

export const groupSettingsBodySchema = z.object({
  who_can_send: z.enum(['all', 'admins']).optional(),
  who_can_add: z.enum(['all', 'admins']).optional(),
  who_can_edit_info: z.enum(['all', 'admins']).optional(),
  slow_mode_seconds: z.number().int().min(0).max(86400).optional(),
  reactions_enabled: z.boolean().optional(),
  allowed_reactions: z.array(z.string().min(1).max(8)).optional(),
});
