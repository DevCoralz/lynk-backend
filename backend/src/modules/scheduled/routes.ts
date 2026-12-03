import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import { scheduleMessage, listScheduled, updateScheduled, cancelScheduled } from './service.js';

const convIdSchema = z.string().uuid();
const schedIdSchema = z.string().uuid();

export async function scheduledRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/conversations/:conversation_id/scheduled-messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: convIdSchema }).parse(request.params);
    const body = z.object({
      text: z.string().optional(),
      media_id: z.string().uuid().optional(),
      sticker_id: z.string().uuid().optional(),
      view_once: z.boolean().optional(),
      send_at: z.string(),
    }).parse(request.body);
    const sm = await scheduleMessage(user_id, params.conversation_id, body);
    return reply.status(201).send({ scheduled_message: sm });
  });

  app.get('/conversations/:conversation_id/scheduled-messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ conversation_id: convIdSchema }).parse(request.params);
    const list = await listScheduled(user_id, params.conversation_id);
    return reply.send({ scheduled_messages: list });
  });

  app.get('/scheduled-messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const list = await listScheduled(user_id);
    return reply.send({ scheduled_messages: list });
  });

  app.patch('/scheduled-messages/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: schedIdSchema }).parse(request.params);
    const body = z.object({ text: z.string().optional(), send_at: z.string().optional() }).parse(request.body);
    const sm = await updateScheduled(user_id, params.id, body);
    return reply.send({ scheduled_message: sm });
  });

  app.delete('/scheduled-messages/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: schedIdSchema }).parse(request.params);
    await cancelScheduled(user_id, params.id);
    return reply.status(204).send();
  });
}