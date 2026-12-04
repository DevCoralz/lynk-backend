import { z } from 'zod';

export const idSchema = z.string().uuid();

export const userIdBodySchema = z.object({ user_id: idSchema });

export const userIdParamSchema = z.object({ user_id: idSchema });
