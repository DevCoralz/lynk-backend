import { z } from 'zod';

export const idSchema = z.string().uuid();

export const conversationIdParamSchema = z.object({ conversation_id: idSchema });

export const channelIdParamSchema = z.object({ id: idSchema });

export const userSettingsBodySchema = z.object({
  last_seen_visibility: z.enum(['everyone', 'contacts', 'nobody']).optional(),
  profile_photo_visibility: z.enum(['everyone', 'contacts', 'nobody']).optional(),
  status_visibility: z.enum(['contacts', 'contacts_except', 'selected', 'nobody']).optional(),
  read_receipts: z.boolean().optional(),
  group_add_permission: z.enum(['everyone', 'contacts', 'nobody']).optional(),
  message_permission: z.enum(['everyone', 'contacts', 'nobody']).optional(),
});

export const chatSettingsBodySchema = z.object({
  muted_until: z.string().datetime().nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  wallpaper: z.string().trim().max(64).nullable().optional(),
});

export const channelSettingsBodySchema = z.object({
  muted_until: z.string().datetime().nullable().optional(),
  comments_enabled: z.boolean().optional(),
  reactions_enabled: z.boolean().optional(),
  allowed_reactions: z.array(z.string().min(1).max(8)).optional(),
});
