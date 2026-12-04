import { z } from 'zod';

export const mediaIdSchema = z.string().uuid('Not a valid media id');

export const mediaIdParamSchema = z.object({ media_id: mediaIdSchema });
