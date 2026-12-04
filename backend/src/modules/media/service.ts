import { config } from '../../shared/config.js';
import { withUser, systemPool } from '../../shared/db/pool.js';
import { badRequest, notFound } from '../../shared/lib/errors.js';
import { uploadToChannel, downloadFromChannel, deleteFromChannel } from '../../shared/telegram.js';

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
  'application/gzip',
  'application/x-gzip',
  'application/x-7z-compressed',
  'application/vnd.rar',
  'application/x-rar-compressed',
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
  if (!data || data.length === 0) return null;

  // Images
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47
  ) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 6) {
    const head = data.toString('ascii', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) {
    return 'image/bmp';
  }
  // TIFF: II*\0 or MM\0*
  if (
    data.length >= 4 &&
    ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) ||
      (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a))
  ) {
    return 'image/tiff';
  }
  if (
    data.length >= 4 &&
    data[0] === 0x00 &&
    data[1] === 0x00 &&
    data[2] === 0x01 &&
    data[3] === 0x00
  ) {
    return 'image/x-icon';
  }

  // ISO base media file format (ftyp box): MP4, MOV, HEIC, AVIF, M4A, 3GP
  if (data.length >= 12 && data.toString('ascii', 4, 8) === 'ftyp') {
    const brand = data.toString('ascii', 8, 12).toLowerCase();
    if (brand === 'avif') return 'image/avif';
    if (
      brand === 'heic' ||
      brand === 'heix' ||
      brand === 'hevc' ||
      brand === 'hevx' ||
      brand === 'mif1' ||
      brand === 'msf1'
    )
      return 'image/heic';
    if (brand === 'qt  ' || brand.startsWith('qt')) return 'video/quicktime';
    if (brand.startsWith('m4a') || brand === 'm4b ' || brand === 'm4p ') return 'audio/mp4';
    if (brand.startsWith('3gp') || brand.startsWith('3g2')) return 'video/3gpp';
    return 'video/mp4';
  }

  // Documents
  if (data.length >= 5 && data.toString('ascii', 0, 5) === '%PDF-') {
    return 'application/pdf';
  }
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b) {
    return 'application/zip';
  }
  // Gzip
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) {
    return 'application/gzip';
  }
  // 7z
  if (
    data.length >= 6 &&
    data[0] === 0x37 &&
    data[1] === 0x7a &&
    data[2] === 0xbc &&
    data[3] === 0xaf &&
    data[4] === 0x27 &&
    data[5] === 0x1c
  ) {
    return 'application/x-7z-compressed';
  }
  // RAR
  if (
    data.length >= 6 &&
    data[0] === 0x52 &&
    data[1] === 0x61 &&
    data[2] === 0x72 &&
    data[3] === 0x21 &&
    data[4] === 0x1a &&
    data[5] === 0x07
  ) {
    return 'application/vnd.rar';
  }

  // Audio / video containers
  if (data.length >= 4 && data.toString('ascii', 0, 4) === 'OggS') {
    return 'audio/ogg';
  }
  if (data.length >= 4 && data.toString('ascii', 0, 4) === 'fLaC') {
    return 'audio/flac';
  }
  // RIFF containers: WEBP already handled; WAVE, AVI
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF') {
    const form = data.toString('ascii', 8, 12);
    if (form === 'WAVE') return 'audio/wav';
    if (form === 'AVI ') return 'video/x-msvideo';
  }
  // Matroska / WebM
  if (
    data.length >= 4 &&
    data[0] === 0x1a &&
    data[1] === 0x45 &&
    data[2] === 0xdf &&
    data[3] === 0xa3
  ) {
    return 'video/webm';
  }
  // FLV
  if (
    data.length >= 4 &&
    data[0] === 0x46 &&
    data[1] === 0x4c &&
    data[2] === 0x56 &&
    data[3] === 0x01
  ) {
    return 'video/x-flv';
  }
  // MPEG-TS: sync byte 0x47 repeated every 188 bytes
  if (data.length >= 189 && data[0] === 0x47 && data[188] === 0x47) {
    return 'video/mp2t';
  }

  // MP3 / AAC (ADTS) frames
  if (data.length >= 3 && data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) {
    return 'audio/mpeg';
  }
  if (data.length >= 2 && data[0] === 0xff && ((data[1] ?? 0) & 0xe0) === 0xe0) {
    // AAC ADTS sync word uses layer bits 00
    if (((data[1] ?? 0) & 0x06) === 0x00) return 'audio/aac';
    return 'audio/mpeg';
  }

  return null;
}

const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/x-icon': 'image/x-icon',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'video/x-matroska': 'video/webm',
  'application/x-gzip': 'application/gzip',
  'application/x-gzip-compressed': 'application/gzip',
  'application/x-rar': 'application/vnd.rar',
  'application/x-rar-compressed': 'application/vnd.rar',
  'application/x-7z-compressed': 'application/x-7z-compressed',
  'application/x-zip-compressed': 'application/zip',
  'application/x-zip': 'application/zip',
  'text/plain; charset=utf-8': 'text/plain',
};

/** Normalize a declared MIME type: lowercase, drop parameters, map aliases. */
export function normalizeMime(mime: string): string {
  if (!mime) return '';
  const base = mime.split(';')[0]!.trim().toLowerCase();
  return MIME_ALIASES[base] ?? base;
}

export function isAllowedMime(mime: string): boolean {
  const normalized = normalizeMime(mime);
  // SVG can carry script; never accept it as an image.
  if (normalized === 'image/svg+xml') return false;
  if (ALLOWED_MIME_PREFIXES.some((p) => normalized.startsWith(p))) return true;
  return ALLOWED_MIME_EXACT.has(normalized);
}

/** Upload bytes to Telegram and store a media row. Returns the media record. */
export async function uploadMedia(
  userId: string,
  data: Buffer,
  fileName: string,
  mimeType: string,
  editedFrom?: string,
): Promise<MediaRow> {
  mimeType = normalizeMime(mimeType);
  if (!data.length) throw badRequest('File is empty');
  if (data.length > config.mediaMaxBytes) throw badRequest('File exceeds size limit');

  const sniffed = sniffMime(data);
  if (sniffed && normalizeMime(sniffed) !== mimeType) {
    throw badRequest('File content does not match declared type');
  }

  const telegramMessageId = await uploadToChannel(data, fileName, mimeType);

  return withUser(userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO media (uploader_id, telegram_message_id, file_name, mime_type, size_bytes, kind, edited_from)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${MEDIA_COLUMNS}`,
      [
        userId,
        telegramMessageId.toString(),
        fileName,
        mimeType,
        data.length,
        kindFromMime(mimeType),
        editedFrom || null,
      ],
    );
    return rows[0] as MediaRow;
  });
}

/** Fetch media bytes. Access check: uploader or participant in a conversation using it. */
export async function downloadMedia(
  userId: string,
  mediaId: string,
): Promise<{ row: MediaRow; data: Buffer }> {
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

  // view-once media is never served through the regular media route.
  const { rows: vo } = await systemPool.query(
    `SELECT 1 FROM messages WHERE media_id = $1 AND view_once = true LIMIT 1`,
    [mediaId],
  );
  if (vo.length) throw notFound('Media not found');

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
