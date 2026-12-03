import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import {
  reactMessage, unreactMessage, listReactions,
  listPacks, getPack, savePack, unsavePack, listFavorites,
  favoriteSticker, unfavoriteSticker, createPack,
} from './service.js';

const messageIdSchema = z.string().uuid();
const packIdSchema = z.string().uuid();
const stickerIdSchema = z.string().uuid();

export async function reactionRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/messages/:id/react', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: messageIdSchema }).parse(request.params);
    const body = z.object({ emoji: z.string().min(1).max(16) }).parse(request.body);
    await reactMessage(user_id, params.id, body.emoji);
    return reply.status(204).send();
  });

  app.delete('/messages/:id/react', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: messageIdSchema }).parse(request.params);
    await unreactMessage(user_id, params.id);
    return reply.status(204).send();
  });

  app.get('/messages/:id/reactions', async (request, reply) => {
    const params = z.object({ id: messageIdSchema }).parse(request.params);
    const reactions = await listReactions(params.id);
    return reply.send({ reactions });
  });

  // stickers
  app.get('/stickers/packs', async (request, reply) => {
    const query = z.object({ q: z.string().optional(), official: z.coerce.boolean().optional() }).parse(request.query);
    const packs = await listPacks(query.q, query.official);
    return reply.send({ packs });
  });

  app.get('/stickers/packs/:id', async (request, reply) => {
    const params = z.object({ id: packIdSchema }).parse(request.params);
    const pack = await getPack(params.id);
    return reply.send({ pack });
  });

  app.post('/stickers/packs', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = z.object({ name: z.string().trim().min(1).max(64), sticker_media_ids: z.array(z.string().uuid()).default([]) }).parse(request.body);
    const pack = await createPack(user_id, body.name, body.sticker_media_ids);
    return reply.status(201).send({ pack });
  });

  app.post('/stickers/packs/:id/save', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: packIdSchema }).parse(request.params);
    await savePack(user_id, params.id);
    return reply.status(204).send();
  });

  app.delete('/stickers/packs/:id/save', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: packIdSchema }).parse(request.params);
    await unsavePack(user_id, params.id);
    return reply.status(204).send();
  });

  app.get('/stickers/favorites', async (request, reply) => {
    const { user_id } = currentUser(request);
    const favs = await listFavorites(user_id);
    return reply.send({ stickers: favs });
  });

  app.post('/stickers/:id/favorite', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: stickerIdSchema }).parse(request.params);
    await favoriteSticker(user_id, params.id);
    return reply.status(204).send();
  });

  app.delete('/stickers/:id/favorite', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: stickerIdSchema }).parse(request.params);
    await unfavoriteSticker(user_id, params.id);
    return reply.status(204).send();
  });
}