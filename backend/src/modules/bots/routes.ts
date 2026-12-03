import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import {
  createBot,
  deleteBot,
  getOwnedBot,
  isValidBotUsername,
  isValidWebhookUrl,
  listBots,
  normalizeCommands,
  rotateBotToken,
  serializeBot,
  updateBot,
} from './service.js';
import { dropPendingUpdates, pendingUpdateCount } from './updates.js';
import { enforceLimit, botCreateLimiter } from '../../services/rate-limit.js';

const botIdSchema = z.string().uuid('Not a valid bot id');

const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(30)
  .refine(isValidBotUsername, 'Bot usernames use a-z, 0-9 and _ and must end with "bot"');

const createSchema = z.object({
  username: usernameSchema,
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(64),
  description: z.string().trim().max(512).nullable().optional(),
});

const patchSchema = z
  .object({
    name: z.string().trim().min(2).max(64).optional(),
    description: z.string().trim().max(512).nullable().optional(),
    commands: z.unknown().optional(),
    webhookUrl: z.string().trim().max(2048).nullable().optional(),
    webhookSecret: z.string().trim().max(256).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export async function botRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.get('/bots', async (request, reply) => {
    const { user_id } = currentUser(request);
    const bots = await listBots(user_id);

    return reply.send({
      bots: bots.map((bot) => serializeBot(bot, bot.pending_updates)),
    });
  });

  app.post('/bots', async (request, reply) => {
    const { user_id } = currentUser(request);
    enforceLimit(botCreateLimiter, user_id, 'You are creating bots too quickly');
    const body = createSchema.parse(request.body);

    const { bot, token } = await createBot(user_id, body);

    // The token is shown once; only its hash is stored.
    return reply.status(201).send({ bot: serializeBot(bot), token });
  });

  app.get('/bots/:bot_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);

    const bot = await getOwnedBot(user_id, params.bot_id);
    return reply.send({ bot: serializeBot(bot, bot.pending_updates) });
  });

  app.patch('/bots/:bot_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);
    const body = patchSchema.parse(request.body);

    const commands = body.commands === undefined ? undefined : normalizeCommands(body.commands);

    if (body.webhookUrl !== undefined && body.webhookUrl !== null) {
      if (!(await isValidWebhookUrl(body.webhookUrl))) {
        throw badRequest('Webhooks need an https URL (http is allowed on localhost)');
      }
    }

    const bot = await updateBot(user_id, params.bot_id, {
      name: body.name,
      description: body.description,
      commands,
      webhookUrl: body.webhookUrl,
      webhookSecret: body.webhookSecret,
    });

    const pending = await pendingUpdateCount(bot.id);
    return reply.send({ bot: serializeBot(bot, pending) });
  });

  app.post('/bots/:bot_id/rotate-token', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);

    const token = await rotateBotToken(user_id, params.bot_id);
    return reply.send({ token });
  });

  app.delete('/bots/:bot_id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);

    await deleteBot(user_id, params.bot_id);
    return reply.status(204).send();
  });

  app.post('/bots/:bot_id/clear-updates', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ bot_id: botIdSchema }).parse(request.params);

    const bot = await getOwnedBot(user_id, params.bot_id);
    await dropPendingUpdates(bot.id);
    return reply.status(204).send();
  });
}
