import type { FastifyInstance } from 'fastify';
import { mediaIdParamSchema } from './schemas.js';
import { config } from '../../shared/config.js';
import { HttpError, badRequest } from '../../shared/lib/errors.js';
import { ERROR_CODES } from '../../shared/error-codes.js';
import { authMiddleware, currentUser } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import {
  downloadMedia,
  uploadMedia,
  deleteMedia,
  isAllowedMime,
  sanitizeFileName,
  normalizeMime,
} from './service.js';
import { enforceLimit, uploadLimiter } from '../../shared/rate-limit.js';
import { isTelegramConfigured } from '../../shared/telegram.js';

function requireStorage(): void {
  if (!isTelegramConfigured()) {
    throw new HttpError(
      503,
      ERROR_CODES.TELEGRAM_NOT_CONFIGURED,
      'Media storage is not configured',
    );
  }
}

export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/media/upload', async (request, reply) => {
    const { user_id } = currentUser(request);
    requireStorage();
    enforceLimit(uploadLimiter, user_id, 'You are uploading files too quickly');

    let file: any = null;
    const fields: Record<string, string> = {};
    const parts = request.parts();
    for await (const part of parts) {
      if (part.type === 'file') {
        if (!file) file = part;
        else {
          for await (const _ of part.file) {
            /* drain */
          }
        }
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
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
    const editedFrom = fields.edited_from;
    const media = await uploadMedia(user_id, data, fileName, mimeType, editedFrom);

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

  app.get('/media/:media_id', async (request, reply) => {
    requireStorage();
    const { user_id } = currentUser(request);
    const params = mediaIdParamSchema.parse(request.params);

    const { row, data } = await downloadMedia(user_id, params.media_id);

    reply.header('Content-Type', row.mime_type);
    reply.header('Content-Length', data.length);
    reply.header('Content-Disposition', `inline; filename="${sanitizeFileName(row.file_name)}"`);
    return reply.send(data);
  });

  // Thumbnail: fallback to original bytes (no image lib available).
  app.get('/media/:media_id/thumbnail', async (request, reply) => {
    requireStorage();
    const { user_id } = currentUser(request);
    const params = mediaIdParamSchema.parse(request.params);

    const { row, data } = await downloadMedia(user_id, params.media_id);

    reply.header('Content-Type', row.mime_type);
    reply.header('Content-Length', data.length);
    return reply.send(data);
  });

  app.delete('/media/:media_id', async (request, reply) => {
    requireStorage();
    const { user_id } = currentUser(request);
    const params = mediaIdParamSchema.parse(request.params);

    await deleteMedia(user_id, params.media_id);
    return reply.status(204).send();
  });
}
