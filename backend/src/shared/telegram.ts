import { TelegramClient, sessions } from 'telegram';

const { StringSession } = sessions;
import { config } from './config.js';
import { HttpError } from './lib/errors.js';
import { ERROR_CODES } from './error-codes.js';

let client: TelegramClient | null = null;
let connecting: Promise<TelegramClient> | null = null;

export function isTelegramConfigured(): boolean {
  return config.telegram.configured;
}

/** Lazy, cached connection. Throws 503 when Telegram is not configured. */
export async function getTelegramClient(): Promise<TelegramClient> {
  if (!isTelegramConfigured()) {
    throw new HttpError(
      503,
      ERROR_CODES.TELEGRAM_NOT_CONFIGURED,
      'Media storage is not configured',
    );
  }

  if (client) return client;
  if (connecting) return connecting;

  connecting = (async () => {
    const c = new TelegramClient(
      new StringSession(config.telegram.session!),
      config.telegram.apiId!,
      config.telegram.apiHash!,
      { connectionRetries: 5 },
    );
    await c.connect();
    if (!(await c.checkAuthorization())) {
      throw new HttpError(
        503,
        ERROR_CODES.TELEGRAM_NOT_AUTHORIZED,
        'Telegram session is not authorized',
      );
    }
    // Warm the entity cache so a numeric channel id (-100...) resolves.
    await c.getDialogs({ limit: 200 });
    client = c;
    return c;
  })();

  try {
    return await connecting;
  } catch (error) {
    connecting = null;
    throw error;
  }
}

/** Upload a buffer to the configured channel. Returns the Telegram message id. */
export async function uploadToChannel(
  data: Buffer,
  fileName: string,
  _mimeType: string,
): Promise<bigint> {
  const c = await getTelegramClient();
  const channel = await c.getEntity(config.telegram.channel!);

  // gramjs accepts a Buffer with a .name property. Copy first so the
  // caller's buffer is never mutated.
  const fileBuffer = Object.assign(Buffer.from(data), { name: fileName });

  // Retry once on flood wait.
  let attempt = 0;
  while (true) {
    try {
      const sent = await c.sendFile(channel, {
        file: fileBuffer,
        caption: fileName,
        forceDocument: true,
      });
      return BigInt(sent.id);
    } catch (error) {
      const rpc = error as { errorMessage?: string; seconds?: number };
      if (rpc.errorMessage === 'FLOOD_WAIT_X' && attempt === 0) {
        const wait = (rpc.seconds ?? 5) * 1000;
        await new Promise((resolve) => setTimeout(resolve, wait));
        attempt += 1;
        continue;
      }
      throw error;
    }
  }
}

/** Download bytes for a previously uploaded message, retrying once on a transient failure. */
export async function downloadFromChannel(telegramMessageId: bigint): Promise<Buffer> {
  try {
    return await downloadOnce(telegramMessageId);
  } catch (error) {
    // A dropped transfer can be transient; give it exactly one more go.
    if (error instanceof HttpError) throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return downloadOnce(telegramMessageId);
  }
}

async function downloadOnce(telegramMessageId: bigint): Promise<Buffer> {
  const c = await getTelegramClient();
  const channel = await c.getEntity(config.telegram.channel!);

  const [message] = await c.getMessages(channel, { ids: Number(telegramMessageId) });
  if (!message) {
    throw new HttpError(404, ERROR_CODES.MEDIA_NOT_FOUND, 'Media not found in storage');
  }

  const data = await c.downloadMedia(message, {});
  if (!data) {
    throw new HttpError(404, ERROR_CODES.MEDIA_NOT_FOUND, 'Media bytes unavailable');
  }
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return Buffer.from(data as unknown as ArrayBuffer);
}

/** Delete the underlying Telegram message (best-effort). */
export async function deleteFromChannel(telegramMessageId: bigint): Promise<void> {
  try {
    const c = await getTelegramClient();
    const channel = await c.getEntity(config.telegram.channel!);
    await c.deleteMessages(channel, [Number(telegramMessageId)], { revoke: true });
  } catch {
    // Best-effort; the DB row is the source of truth for access.
  }
}
