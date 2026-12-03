import { systemPool } from '../../shared/db/pool.js';
import { notFound } from '../../shared/lib/errors.js';
import { emitToUser } from '../../shared/realtime/hub.js';
export type WebhookTarget = {
  id: string;
  webhook_url: string | null;
  webhook_secret: string | null;
};

type MessageLike = {
  id: string;
  conversation_id: string;
  text: string;
  media_id: string | null;
  created_at: Date;
};

type Person = {
  id: string;
  name: string;
  username: string | null;
  is_bot: boolean;
};

const UPDATE_TIMEOUT_MS = 5000;
// Attempts made inline, while the sender's request is still in flight.
export const WEBHOOK_ATTEMPTS = 3;

async function person(id: string): Promise<Person | null> {
  const { rows } = await systemPool.query(
    'SELECT id, name, username, is_bot FROM users WHERE id = $1',
    [id],
  );
  return (rows[0] as Person | undefined) ?? null;
}

async function mediaSummary(mediaId: string) {
  const { rows } = await systemPool.query(
    'SELECT id, kind, mime_type, file_name, size_bytes FROM media WHERE id = $1',
    [mediaId],
  );
  return rows[0] ?? null;
}

async function recordError(botId: string, message: string) {
  await systemPool
    .query(
      'UPDATE bots SET last_error_message = $2, last_error_at = now() WHERE id = $1',
      [botId, message.slice(0, 500)],
    )
    .catch(() => undefined);
}

/**
 * Posts one update to a bot's webhook, retrying inline a few times. Returns
 * whether the bot acknowledged it; a persistent failure is left for the
 * webhook-delivery worker, which retries from the bot_updates queue.
 */
export async function deliverWebhook(
  bot: WebhookTarget,
  updateId: string,
  payload: unknown,
): Promise<boolean> {
  if (!bot.webhook_url) return false;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-lynk-bot-api-update-id': updateId,
  };
  if (bot.webhook_secret) headers['x-lynk-bot-api-secret-token'] = bot.webhook_secret;

  for (let attempt = 0; attempt < WEBHOOK_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(bot.webhook_url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS),
        redirect: 'error',
      });

      if (response.ok) {
        await systemPool.query(
          'UPDATE bot_updates SET delivered_at = now() WHERE update_id = $1',
          [updateId],
        );
        await systemPool.query(
          'UPDATE bots SET last_error_message = NULL, last_error_at = NULL WHERE id = $1',
          [bot.id],
        );
        return true;
      }

      await recordError(bot.id, `Webhook responded with ${response.status}`);
    } catch (error) {
      await recordError(bot.id, error instanceof Error ? error.message : 'Webhook failed');
    }

    if (attempt + 1 < WEBHOOK_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }

  return false;
}

/** Counts one delivery pass so the retry worker knows this update was queued
 * for a webhook (polling-only updates keep delivery_attempts at 0) and when to
 * stop retrying it. */
export async function markWebhookAttempt(updateId: string): Promise<void> {
  await systemPool
    .query(
      `UPDATE bot_updates SET delivery_attempts = delivery_attempts + 1, last_attempt_at = now()
       WHERE update_id = $1`,
      [updateId],
    )
    .catch(() => undefined);
}

async function insertUpdate(
  botId: string,
  build: (updateId: number) => unknown,
): Promise<{ updateId: string; payload: unknown }> {
  const inserted = await systemPool.query(
    `INSERT INTO bot_updates (bot_id, payload) VALUES ($1, '{}'::jsonb) RETURNING update_id`,
    [botId],
  );
  const updateId = String(inserted.rows[0].update_id);
  const payload = build(Number(updateId));

  await systemPool.query('UPDATE bot_updates SET payload = $2 WHERE update_id = $1', [
    updateId,
    JSON.stringify(payload),
  ]);

  const { rows } = await systemPool.query(
    'SELECT id, webhook_url, webhook_secret FROM bots WHERE id = $1',
    [botId],
  );
  const bot = rows[0] as WebhookTarget | undefined;
  if (bot?.webhook_url) {
    await markWebhookAttempt(updateId);
    // Best effort and non-blocking: the delivery worker retries failures.
    void deliverWebhook(bot, updateId, payload).catch(() => undefined);
  }

  return { updateId, payload };
}

/**
 * Queues a `message` update for every bot in the conversation. Bot replies and
 * bot-to-bot traffic are skipped, so a bot never receives its own message.
 */
export async function enqueueMessageUpdate(
  conversationId: string,
  message: MessageLike,
  senderId: string,
): Promise<void> {
  const sender = await person(senderId);
  if (!sender || sender.is_bot) return;

  const { rows: bots } = await systemPool.query(
    `SELECT b.id FROM conversation_participants cp
     JOIN bots b ON b.user_id = cp.user_id
     WHERE cp.conversation_id = $1 AND cp.user_id <> $2`,
    [conversationId, senderId],
  );
  if (bots.length === 0) return;

  const media = message.media_id ? await mediaSummary(message.media_id) : null;
  const date = Math.floor(new Date(message.created_at).getTime() / 1000);

  for (const row of bots) {
    await insertUpdate(row.id as string, (updateId) => ({
      update_id: updateId,
      message: {
        message_id: message.id,
        date,
        text: message.text,
        chat: {
          id: conversationId,
          type: 'private',
          first_name: sender.name,
          username: sender.username,
        },
        from: {
          id: sender.id,
          is_bot: false,
          first_name: sender.name,
          username: sender.username,
        },
        ...(message.media_id
          ? {
              media_id: message.media_id,
              media: media
                ? {
                    kind: media.kind,
                    mime_type: media.mime_type,
                    file_name: media.file_name,
                    size_bytes: media.size_bytes,
                  }
                : null,
            }
          : {}),
      },
    }));
    try {
      const { runFlowsForMessage } = await import('../automation/service.js');
      await runFlowsForMessage(row.id as string, conversationId, message).catch(() => undefined);
    } catch {
      // automation runtime is best-effort
    }
  }
}

/** Queues a `callback_query` update and returns its id for the button click. */
export async function enqueueCallbackQuery(
  botId: string,
  conversationId: string,
  messageId: string,
  from: Person,
  data: string,
): Promise<string> {
  const callbackId = crypto.randomUUID();

  await insertUpdate(botId, (updateId) => ({
    update_id: updateId,
    callback_query: {
      id: callbackId,
      from: {
        id: from.id,
        is_bot: from.is_bot,
        first_name: from.name,
        username: from.username,
      },
      message: {
        message_id: messageId,
        chat: {
          id: conversationId,
          type: 'private',
          first_name: from.name,
          username: from.username,
        },
      },
      chat_instance: conversationId,
      data,
    },
  }));

  return callbackId;
}

/** Sends the answer back to the person who tapped the button. */
export async function answerCallbackQuery(
  botId: string,
  callbackId: string,
  text: string | null,
  showAlert: boolean,
): Promise<void> {
  const { rows } = await systemPool.query(
    `SELECT payload FROM bot_updates
     WHERE bot_id = $1 AND payload->'callback_query'->>'id' = $2
     LIMIT 1`,
    [botId, callbackId],
  );
  if (!rows[0]) throw notFound('Callback query not found');

  const payload = rows[0].payload as {
    callback_query?: { from?: { id?: string } };
  };
  const userId = payload.callback_query?.from?.id;
  if (!userId) return;

  emitToUser(userId, 'callback:answer', {
    callback_query_id: callbackId,
    text,
    show_alert: showAlert,
  });
}

/** Long polls for pending updates, deleting everything below the offset. */
export async function getUpdates(
  botId: string,
  offset: number | null,
  limit: number,
  timeoutSeconds: number,
  allowedUpdates: string[],
): Promise<unknown[]> {
  const deadline = Date.now() + timeoutSeconds * 1000;

  for (;;) {
    if (offset !== null) {
      await systemPool.query('DELETE FROM bot_updates WHERE bot_id = $1 AND update_id < $2', [
        botId,
        offset,
      ]);
    }

    const { rows } = await systemPool.query(
      `SELECT update_id, payload FROM bot_updates
       WHERE bot_id = $1
         AND delivered_at IS NULL
         AND ($2::bigint IS NULL OR update_id >= $2)
       ORDER BY update_id ASC
       LIMIT $3`,
      [botId, offset, limit],
    );

    let updates = rows.map((row) => row.payload as Record<string, unknown>);
    if (allowedUpdates.length > 0) {
      updates = updates.filter((update) =>
        allowedUpdates.some((key) => key in update && key !== 'update_id'),
      );
    }

    if (updates.length > 0 || Date.now() >= deadline) return updates;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export async function pendingUpdateCount(botId: string): Promise<number> {
  const { rows } = await systemPool.query(
    `SELECT count(*)::int AS n FROM bot_updates
     WHERE bot_id = $1 AND delivered_at IS NULL`,
    [botId],
  );
  return rows[0]?.n ?? 0;
}

export async function dropPendingUpdates(botId: string): Promise<void> {
  await systemPool.query('DELETE FROM bot_updates WHERE bot_id = $1', [botId]);
}

export async function setWebhook(
  botId: string,
  url: string,
  secret: string | null,
): Promise<void> {
  await systemPool.query(
    `UPDATE bots SET webhook_url = $2, webhook_secret = $3,
            last_error_message = NULL, last_error_at = NULL, updated_at = now()
     WHERE id = $1`,
    [botId, url, secret],
  );
}

export async function clearWebhook(botId: string): Promise<void> {
  await systemPool.query(
    `UPDATE bots SET webhook_url = NULL, webhook_secret = NULL,
            last_error_message = NULL, last_error_at = NULL, updated_at = now()
     WHERE id = $1`,
    [botId],
  );
}

export async function setBotCommands(botId: string, commands: unknown): Promise<void> {
  await systemPool.query(
    'UPDATE bots SET commands = $2, updated_at = now() WHERE id = $1',
    [botId, JSON.stringify(commands)],
  );
}
