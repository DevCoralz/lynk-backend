import { z } from 'zod';

export const botIdSchema = z.string().uuid('Not a valid bot id');
export const flowIdSchema = z.string().uuid('Not a valid flow id');

export const botIdParamSchema = z.object({ bot_id: botIdSchema });

export const botAndFlowParamSchema = z.object({
  bot_id: botIdSchema,
  flow_id: flowIdSchema,
});

export const botAndKeyParamSchema = z.object({
  bot_id: botIdSchema,
  key: z.string().min(1).max(64),
});

export const stepSchema = z.object({
  action_type: z.string(),
  action_config: z.unknown().optional(),
});

export const createFlowBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  trigger_type: z.string(),
  trigger_config: z.unknown().optional(),
  steps: z.array(stepSchema).optional(),
  is_enabled: z.boolean().optional(),
});

export const updateFlowBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  is_enabled: z.boolean().optional(),
  trigger_type: z.string().optional(),
  trigger_config: z.unknown().optional(),
  steps: z.array(stepSchema).optional(),
});

export const setVariableBodySchema = z.object({ value: z.string() });
