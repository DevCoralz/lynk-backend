import { z } from 'zod';

export const idSchema = z.string().uuid();

export const idParamSchema = z.object({ id: idSchema });

export const postAndCommentParamSchema = z.object({
  id: z.string().uuid(),
  comment_id: z.string().uuid(),
});

export const channelAndPostParamSchema = z.object({
  id: idSchema,
  post_id: z.string().uuid(),
});

export const codeParamSchema = z.object({ code: z.string() });

export const createChannelBodySchema = z.object({
  name: z.string().trim().min(1).max(64),
  username: z.string().trim().toLowerCase().min(3).max(32).optional(),
  description: z.string().trim().max(512).optional(),
  is_public: z.boolean().default(true),
});

export const channelsQuerySchema = z.object({
  q: z.string().trim().optional(),
  mine: z.coerce.boolean().optional(),
});

export const updateChannelBodySchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(512).nullable().optional(),
  is_public: z.boolean().optional(),
});

export const channelPostsQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const createPostBodySchema = z.object({
  text: z.string().trim().max(5000).optional(),
  media_id: z.string().uuid().optional(),
});

export const reactBodySchema = z.object({ emoji: z.string().min(1).max(8) });

export const createCommentBodySchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

export const commentsQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const avatarBodySchema = z.object({ media_id: z.string().uuid() });
