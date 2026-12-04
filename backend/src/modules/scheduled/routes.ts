import type { FastifyInstance } from 'fastify';
import {
  conversationIdParamSchema,
  createScheduledBodySchema,
  scheduledIdParamSchema,
  updateScheduledBodySchema,
} from './schemas.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import { scheduleMessage, listScheduled, updateScheduled, cancelScheduled } from './service.js';

export async function scheduledRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/conversations/:conversation_id/scheduled-messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
    const body = createScheduledBodySchema.parse(request.body);
    const sm = await scheduleMessage(user_id, params.conversation_id, body);
    return reply.status(201).send({ scheduled_message: sm });
  });

  app.get('/conversations/:conversation_id/scheduled-messages', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = conversationIdParamSchema.parse(request.params);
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
    const params = scheduledIdParamSchema.parse(request.params);
    const body = updateScheduledBodySchema.parse(request.body);
    const sm = await updateScheduled(user_id, params.id, body);
    return reply.send({ scheduled_message: sm });
  });

  app.delete('/scheduled-messages/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = scheduledIdParamSchema.parse(request.params);
    await cancelScheduled(user_id, params.id);
    return reply.status(204).send();
  });
}
