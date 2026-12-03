import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { HttpError, badRequest } from '../lib/errors.js';
import { authMiddleware, currentUser } from '../middleware/auth.js';
import { requireProfileSetup } from '../middleware/profile.js';
import { downloadMedia, uploadMedia, deleteMedia, isAllowedMime, sanitizeFileName, normalizeMime } from '../services/media.js';
import { enforceLimit, uploadLimiter } from '../services/rate-limit.js';
import { isTelegramConfigured } from '../services/telegram.js';

const mediaIdSchema = z.string().uuid('Not a valid media id');

/** Media endpoints fail fast when storage is not configured. */
function requireStorage(): void {
  if (!isTelegramConfigured()) {
    throw new HttpError(503, 'TELEGRAM_NOT_CONFIGURED', 'Media storage is not configured');
  }
}

export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  // ------------------------------------------------------------- upload
  app.post('/media/upload', async (request, reply) => {
    const { user_id } = currentUser(request);
    requireStorage();
    enforceLimit(uploadLimiter, user_id, 'You are uploading files too quickly');

    const file = await request.file();
    if (!file) throw badRequest('No file provided');

    const mimeType = normalizeMime(file.mimetype);
    if (!isAllowedMime(mimeType)) {
      throw badRequest('Unsupported file type');
    }

    const chunks: Buffer[] = [];
    for await (const chunk of file.file) {
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);

    if (data.length === 0) throw badRequest('File is empty');
    if (data.length > config.mediaMaxBytes) throw badRequest('File exceeds size limit');

    const fileName = file.filename || 'upload';
    const media = await uploadMedia(user_id, data, fileName, mimeType);

    return reply.status(201).send({
      media: {
        media_id: media.id,
        file_name: media.file_name,
        mime_type: media.mime_type,
        size_bytes: media.size_bytes,
        kind: media.kind,
        created_at: media.created_at,
      },
    });
  });

  // ------------------------------------------------------------- download
  app.get('/media/:media_id', async (request, reply) => {
    requireStorage();
    const { user_id } = currentUser(request);
    const params = z.object({ media_id: mediaIdSchema }).parse(request.params);

    const { row, data } = await downloadMedia(user_id, params.media_id);

    reply.header('Content-Type', row.mime_type);
    reply.header('Content-Length', data.length);
    reply.header('Content-Disposition', `inline; filename="${sanitizeFileName(row.file_name)}"`);
    return reply.send(data);
  });

  // ------------------------------------------------------------- delete
  app.delete('/media/:media_id', async (request, reply) => {
    requireStorage();
    const { user_id } = currentUser(request);
    const params = z.object({ media_id: mediaIdSchema }).parse(request.params);

    await deleteMedia(user_id, params.media_id);
    return reply.status(204).send();
  });
}
