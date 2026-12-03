import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import {
  createFlow, deleteFlow, getFlow, listFlows, listRuns, listVariables,
  publishBot, setVariable, deleteVariable, testFlow, updateFlow, discoverBots,
} from './service.js';

const botIdSchema = z.string().uuid('Not a valid bot id');
const flowIdSchema = z.string().uuid('Not a valid flow id');

export async function botAutomationRoutes(app: FastifyInstance): Promise<void> {
  // Public discovery (no auth? spec optional). Keep auth for consistency but allow unauth? We'll require auth for all under /api/v1. Actually discover public. Make a separate public route without auth hook by not adding hook globally? We add hook but skip? Simpler: require auth everywhere; discover returns published bots.
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  const discoverHandler = async (request: any, reply: any) => {
    const q = (request.query as { q?: string })?.q ?? (request.body as { q?: string })?.q;
    const bots = await discoverBots(q);
    return reply.send({ bots });
  };
  app.get('/bots/discover', discoverHandler);
  app.post('/bots/discover', discoverHandler);

  app.get('/bots/:bot_id/flows', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);
    const flows = await listFlows(user_id, params.bot_id);
    return reply.send({ flows });
  });

  app.post('/bots/:bot_id/flows', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(80),
      trigger_type: z.string(),
      trigger_config: z.unknown().optional(),
      steps: z.array(z.object({ action_type: z.string(), action_config: z.unknown().optional() })).optional(),
      is_enabled: z.boolean().optional(),
    }).parse(request.body);
    const flow = await createFlow(user_id, params.bot_id, body);
    return reply.status(201).send({ flow });
  });

  app.patch('/bots/:bot_id/flows/:flow_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema, flow_id: flowIdSchema }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(80).optional(),
      is_enabled: z.boolean().optional(),
      trigger_type: z.string().optional(),
      trigger_config: z.unknown().optional(),
      steps: z.array(z.object({ action_type: z.string(), action_config: z.unknown().optional() })).optional(),
    }).parse(request.body);
    const flow = await updateFlow(user_id, params.bot_id, params.flow_id, body);
    return reply.send({ flow });
  });

  app.delete('/bots/:bot_id/flows/:flow_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema, flow_id: flowIdSchema }).parse(request.params);
    await deleteFlow(user_id, params.bot_id, params.flow_id);
    return reply.status(204).send();
  });

  app.post('/bots/:bot_id/flows/:flow_id/test', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema, flow_id: flowIdSchema }).parse(request.params);
    const body = (request.body ?? {}) as { sample?: unknown };
    const result = await testFlow(user_id, params.bot_id, params.flow_id, body.sample);
    return reply.send(result);
  });

  app.get('/bots/:bot_id/flows/:flow_id/runs', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema, flow_id: flowIdSchema }).parse(request.params);
    const runs = await listRuns(user_id, params.bot_id, params.flow_id);
    return reply.send({ runs });
  });

  app.get('/bots/:bot_id/variables', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);
    const variables = await listVariables(user_id, params.bot_id);
    return reply.send({ variables });
  });

  app.patch('/bots/:bot_id/variables/:key', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema, key: z.string().min(1).max(64) }).parse(request.params);
    const body = z.object({ value: z.string() }).parse(request.body);
    await setVariable(user_id, params.bot_id, params.key, body.value);
    return reply.send({ key: params.key, value: body.value });
  });

  app.delete('/bots/:bot_id/variables/:key', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema, key: z.string().min(1).max(64) }).parse(request.params);
    await deleteVariable(user_id, params.bot_id, params.key);
    return reply.status(204).send();
  });

  app.post('/bots/:bot_id/publish', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);
    await publishBot(user_id, params.bot_id);
    return reply.send({ published: true });
  });
}