import { z } from 'zod';

export const statusIdSchema = z.string().uuid();

export const statusIdParamSchema = z.object({ id: statusIdSchema });

export const createStatusBodySchema = z.object({
  type: z.enum(['text', 'image', 'video', 'voice']),
  text: z.string().trim().max(500).optional(),
  media_id: z.string().uuid().optional(),
  bg_color: z.string().trim().max(16).optional(),
  audience: z.enum(['contacts', 'contacts_except', 'selected']).default('contacts'),
  audience_ids: z.array(z.string().uuid()).default([]),
  expires_in_hours: z.number().int().min(1).max(24).default(24),
});

export const reactBodySchema = z.object({ emoji: z.string().min(1).max(8) });
