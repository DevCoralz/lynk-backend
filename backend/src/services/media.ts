import { config } from '../config.js';
import { withUser, systemPool } from '../db/pool.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { uploadToChannel, downloadFromChannel, deleteFromChannel } from './telegram.js';

export type MediaRow = {
  id: string;
  uploader_id: string;
  telegram_message_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: string;
  created_at: Date;
};

const MEDIA_COLUMNS =
  'id, uploader_id, telegram_message_id, file_name, mime_type, size_bytes, kind, created_at';

const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const ALLOWED_MIME_EXACT = new Set([
  'application/pdf',
  'text/plain',
  'application/json',
  'application/zip',
  'application/octet-stream',
]);

export function kindFromMime(mime: string): string {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\r\n"\\]/g, '_').replace(/[^\x20-\x7e]/g, '_');
}

export function sniffMime(data: Buffer): string | null {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 6) {
    const head = data.toString('ascii', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (data.length >= 5 && data.toString('ascii', 0, 5) === '%PDF-') {
    return 'application/pdf';
  }
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b) {
    return 'application/zip';
  }
  return null;
}

export function isAllowedMime(mime: string): boolean {
  // SVG can carry script; never accept it as an image.
  if (mime === 'image/svg+xml') return false;
  if (ALLOWED_MIME_PREFIXES.some((p) => mime.startsWith(p))) return true;
  return ALLOWED_MIME_EXACT.has(mime);
}

/** Upload bytes to Telegram and store a media row. Returns the media record. */
export async function uploadMedia(
  userId: string,
  data: Buffer,
  fileName: string,
  mimeType: string,
): Promise<MediaRow> {
  if (!data.length) throw badRequest('File is empty');
  if (data.length > config.mediaMaxBytes) throw badRequest('File exceeds size limit');

  const sniffed = sniffMime(data);
  if (sniffed && sniffed !== mimeType) {
    throw badRequest('File content does not match declared type');
  }

  const telegramMessageId = await uploadToChannel(data, fileName, mimeType);

  return withUser(userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO media (uploader_id, telegram_message_id, file_name, mime_type, size_bytes, kind)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${MEDIA_COLUMNS}`,
      [userId, telegramMessageId.toString(), fileName, mimeType, data.length, kindFromMime(mimeType)],
    );
    return rows[0] as MediaRow;
  });
}

/** Fetch media bytes. Access check: uploader or participant in a conversation using it. */
export async function downloadMedia(userId: string, mediaId: string): Promise<{ row: MediaRow; data: Buffer }> {
  // Access check via system pool (cross-user read).
  const { rows } = await systemPool.query(
    `SELECT m.id, m.uploader_id, m.telegram_message_id, m.file_name, m.mime_type,
            m.size_bytes, m.kind, m.created_at
     FROM media m
     WHERE m.id = $1
       AND (
         m.uploader_id = $2
         OR EXISTS (
           SELECT 1 FROM messages msg
           JOIN conversation_participants cp ON cp.conversation_id = msg.conversation_id
           WHERE msg.media_id = m.id AND cp.user_id = $2
         )
       )`,
    [mediaId, userId],
  );

  if (!rows[0]) throw notFound('Media not found');

  const row = rows[0] as MediaRow;
  const data = await downloadFromChannel(BigInt(row.telegram_message_id));
  return { row, data };
}

/** Delete a media row and best-effort delete from Telegram. Only the uploader. */
export async function deleteMedia(userId: string, mediaId: string): Promise<void> {
  const rows = await withUser(userId, async (client) => {
    const { rows } = await client.query(
      `DELETE FROM media WHERE id = $1 AND uploader_id = $2 RETURNING telegram_message_id`,
      [mediaId, userId],
    );
    return rows;
  });

  if (!rows[0]) throw notFound('Media not found');

  await deleteFromChannel(BigInt(rows[0].telegram_message_id));
}
