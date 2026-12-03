import { systemPool } from '../shared/db/pool.js';
import { deliverWebhook, markWebhookAttempt, type WebhookTarget } from '../modules/bots/updates.js';

// Attempts are counted per retry pass, not per HTTP call. The inline delivery
// at update creation already counts as one pass, so this cap is on top of it.
const MAX_DELIVERY_ATTEMPTS = 5;
// Stop retrying old updates: a bot that was offline for an hour gets a fresh
// queue, not a burst of stale webhooks on its next connection.
const RETRY_WINDOW_MS = 60 * 60 * 1000;

/** Undelivered updates that were queued for webhook delivery (polling-only bots
 * never get delivery_attempts, so they are skipped). */
export async function retryPendingWebhooks(
  limit = 20,
): Promise<{ attempted: number; delivered: number }> {
  const { rows } = await systemPool.query(
    `SELECT bu.update_id, bu.payload, b.id, b.webhook_url, b.webhook_secret
     FROM bot_updates bu
     JOIN bots b ON b.id = bu.bot_id
     WHERE bu.delivered_at IS NULL
       AND bu.delivery_attempts > 0
       AND bu.delivery_attempts < $1
       AND b.webhook_url IS NOT NULL
       AND bu.created_at > now() - ($2::bigint * interval '1 millisecond')
     ORDER BY bu.update_id ASC
     LIMIT $3`,
    [MAX_DELIVERY_ATTEMPTS, RETRY_WINDOW_MS, limit],
  );

  let delivered = 0;
  for (const row of rows) {
    const updateId = String(row.update_id);
    const bot: WebhookTarget = {
      id: row.id as string,
      webhook_url: row.webhook_url as string | null,
      webhook_secret: row.webhook_secret as string | null,
    };

    if (await deliverWebhook(bot, updateId, row.payload)) delivered += 1;
    await markWebhookAttempt(updateId);
  }

  return { attempted: rows.length, delivered };
}
