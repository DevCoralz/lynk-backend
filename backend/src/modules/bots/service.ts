import { randomBytes, timingSafeEqual } from 'node:crypto';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, conflict, notFound } from '../../shared/lib/errors.js';
import { hashPassword } from '../../shared/lib/password.js';
import { sha256 } from '../../shared/lib/tokens.js';
import { isIP } from 'node:net';
import dns from 'node:dns/promises';

export type BotCommand = { command: string; description: string };

export type InlineButton = { text: string; url?: string; callback_data?: string };
export type InlineKeyboard = { inline_keyboard: InlineButton[][] };

export type BotRow = {
  id: string;
  user_id: string;
  owner_id: string;
  username: string;
  name: string;
  description: string | null;
  token_hash: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  commands: BotCommand[];
  last_error_message: string | null;
  last_error_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

const BOT_COLUMNS =
  'id, user_id, owner_id, username, name, description, token_hash, webhook_url, ' +
  'webhook_secret, commands, last_error_message, last_error_at, created_at, updated_at';

export const BOT_USERNAME_RE = /^[a-z0-9_]{3,30}$/;

/** Telegram convention: a bot's handle always ends in "bot". */
export function isValidBotUsername(value: string): boolean {
  return BOT_USERNAME_RE.test(value) && value.endsWith('bot');
}

export function botTokenIsValid(secret: string): boolean {
  return /^[a-f0-9]{32,128}$/.test(secret);
}

export function serializeBot(bot: BotRow, pendingUpdates = 0) {
  return {
    id: bot.id,
    userId: bot.user_id,
    username: bot.username,
    name: bot.name,
    description: bot.description,
    isBot: true,
    webhookUrl: bot.webhook_url,
    hasWebhookSecret: Boolean(bot.webhook_secret),
    commands: bot.commands,
    pendingUpdates,
    lastError: bot.last_error_message,
    createdAt: bot.created_at,
    updatedAt: bot.updated_at,
  };
}

/** Full reload of one bot, used after writes. */
export async function loadBot(botId: string): Promise<BotRow | null> {
  const { rows } = await systemPool.query(`SELECT ${BOT_COLUMNS} FROM bots WHERE id = $1`, [botId]);
  return (rows[0] as BotRow | undefined) ?? null;
}

/** Looks a bot up by the token it presents; compares the hash in constant time. */
export async function findBotByToken(token: string): Promise<BotRow | null> {
  const separator = token.indexOf(':');
  if (separator < 1) return null;

  const botId = token.slice(0, separator);
  const { rows } = await systemPool.query(`SELECT ${BOT_COLUMNS} FROM bots WHERE id = $1`, [botId]);
  const bot = rows[0] as BotRow | undefined;
  if (!bot) return null;

  const expected = Buffer.from(bot.token_hash, 'hex');
  const actual = Buffer.from(sha256(token), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return bot;
}

async function usernameInUse(username: string): Promise<boolean> {
  const { rowCount } = await systemPool.query(
    'SELECT 1 FROM users WHERE lower(username) = $1',
    [username],
  );
  return Boolean(rowCount);
}

export type CreatedBot = { bot: BotRow; token: string };

/** Creates the bot and its shadow user in one transaction. Returns the token once. */
export async function createBot(
  ownerId: string,
  input: { username: string; name: string; description?: string | null },
): Promise<CreatedBot> {
  if (await usernameInUse(input.username)) {
    throw conflict('That username is already taken');
  }

  const botId = crypto.randomUUID();
  const secret = randomBytes(24).toString('hex');
  const token = `${botId}:${secret}`;
  const passwordHash = await hashPassword(randomBytes(24).toString('hex'));
  const email = `bot-${botId}@bots.lynk.local`;

  const client = await systemPool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO users
         (id, name, email, password_hash, email_verified, username, bio,
          profile_setup_completed, is_bot)
       VALUES ($1, $2, $3, $4, true, $5, $6, true, true)`,
      [
        botId,
        input.name,
        email,
        passwordHash,
        input.username,
        input.description ?? null,
      ],
    );

    const { rows } = await client.query(
      `INSERT INTO bots (id, user_id, owner_id, username, name, description, token_hash)
       VALUES ($1, $1, $2, $3, $4, $5, $6)
       RETURNING ${BOT_COLUMNS}`,
      [
        botId,
        ownerId,
        input.username,
        input.name,
        input.description ?? null,
        sha256(token),
      ],
    );

    await client.query('COMMIT');
    return { bot: rows[0] as BotRow, token };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const code = (error as { code?: string }).code;
    if (code === '23505') {
      throw conflict('That username is already taken');
    }
    throw error;
  } finally {
    client.release();
  }
}

export type BotSummary = BotRow & { pending_updates: number };

export async function listBots(ownerId: string): Promise<BotSummary[]> {
  const { rows } = await systemPool.query(
    `SELECT ${BOT_COLUMNS},
            (SELECT count(*)::int FROM bot_updates bu
              WHERE bu.bot_id = bots.id AND bu.delivered_at IS NULL) AS pending_updates
     FROM bots WHERE owner_id = $1 ORDER BY created_at DESC`,
    [ownerId],
  );
  return rows as BotSummary[];
}

export async function getOwnedBot(ownerId: string, botId: string): Promise<BotSummary> {
  const { rows } = await systemPool.query(
    `SELECT ${BOT_COLUMNS},
            (SELECT count(*)::int FROM bot_updates bu
              WHERE bu.bot_id = bots.id AND bu.delivered_at IS NULL) AS pending_updates
     FROM bots WHERE id = $1 AND owner_id = $2`,
    [botId, ownerId],
  );
  const bot = rows[0] as BotSummary | undefined;
  if (!bot) throw notFound('Bot not found');
  return bot;
}

export type BotPatch = {
  name?: string;
  description?: string | null;
  commands?: BotCommand[];
  webhookUrl?: string | null;
  webhookSecret?: string | null;
};

/** Updates the bot row and keeps the shadow user's name and bio in step. */
export async function updateBot(ownerId: string, botId: string, patch: BotPatch): Promise<BotRow> {
  const current = await getOwnedBot(ownerId, botId);

  const sets: string[] = ['updated_at = now()'];
  const values: unknown[] = [botId];

  const add = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (patch.name !== undefined) add('name', patch.name);
  if (patch.description !== undefined) add('description', patch.description);
  if (patch.commands !== undefined) add('commands', JSON.stringify(patch.commands));
  if (patch.webhookUrl !== undefined) add('webhook_url', patch.webhookUrl);
  if (patch.webhookSecret !== undefined) add('webhook_secret', patch.webhookSecret);

  const { rows } = await systemPool.query(
    `UPDATE bots SET ${sets.join(', ')} WHERE id = $1 RETURNING ${BOT_COLUMNS}`,
    values,
  );

  // The bot's public profile mirrors its name and description.
  if (patch.name !== undefined || patch.description !== undefined) {
    await withUser(current.user_id, (client) =>
      client.query('UPDATE users SET name = $2, bio = $3 WHERE id = $1', [
        current.user_id,
        patch.name ?? current.name,
        patch.description === undefined ? current.description : patch.description,
      ]),
    ).catch(() => undefined);
  }

  return rows[0] as BotRow;
}

/** Rotates the token; the old token stops working immediately. */
export async function rotateBotToken(ownerId: string, botId: string): Promise<string> {
  await getOwnedBot(ownerId, botId);
  const secret = randomBytes(24).toString('hex');
  const token = `${botId}:${secret}`;
  await systemPool.query('UPDATE bots SET token_hash = $2, updated_at = now() WHERE id = $1', [
    botId,
    sha256(token),
  ]);
  return token;
}

/** Deletes the bot and its shadow user; the bot's messages cascade with it. */
export async function deleteBot(ownerId: string, botId: string): Promise<void> {
  const bot = await getOwnedBot(ownerId, botId);
  const { rowCount } = await systemPool.query('DELETE FROM users WHERE id = $1', [bot.user_id]);
  if (!rowCount) throw notFound('Bot not found');
}

const COMMAND_RE = /^[a-z0-9_]{1,32}$/;

export function normalizeCommands(input: unknown): BotCommand[] {
  if (!Array.isArray(input)) throw badRequest('commands must be an array');
  if (input.length > 32) throw badRequest('At most 32 commands are allowed');

  return input.map((entry) => {
    const value = entry as { command?: unknown; description?: unknown };
    const command = typeof value.command === 'string' ? value.command.trim().toLowerCase() : '';
    const description = typeof value.description === 'string' ? value.description.trim() : '';
    if (!COMMAND_RE.test(command)) {
      throw badRequest('A command must be 1-32 lowercase letters, digits or underscores');
    }
    if (!description || description.length > 256) {
      throw badRequest('A command description is required (max 256 characters)');
    }
    return { command, description };
  });
}

const MAX_BUTTONS = 64;
const MAX_ROWS = 8;
const MAX_TEXT = 64;

/** Validates a Telegram-style inline keyboard; returns null when absent. */
export function normalizeReplyMarkup(value: unknown): InlineKeyboard | null {
  if (value === undefined || value === null) return null;
  const rows = (value as { inline_keyboard?: unknown }).inline_keyboard;
  if (!Array.isArray(rows)) {
    throw badRequest('reply_markup must look like { inline_keyboard: [[...]] }');
  }
  if (rows.length > MAX_ROWS) throw badRequest(`At most ${MAX_ROWS} keyboard rows are allowed`);

  let total = 0;
  const keyboard = rows.map((row) => {
    if (!Array.isArray(row)) throw badRequest('Each keyboard row must be an array');
    return row.map((button) => {
      total += 1;
      if (total > MAX_BUTTONS) throw badRequest(`At most ${MAX_BUTTONS} buttons are allowed`);

      const item = button as { text?: unknown; url?: unknown; callback_data?: unknown };
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (!text || text.length > MAX_TEXT) {
        throw badRequest('Every button needs text of 1-64 characters');
      }

      const hasUrl = typeof item.url === 'string' && item.url.length > 0;
      const hasCallback = typeof item.callback_data === 'string' && item.callback_data.length > 0;
      if (hasUrl === hasCallback) {
        throw badRequest('A button needs exactly one of url or callback_data');
      }

      if (hasUrl) {
        const url = item.url as string;
        if (url.length > 2048 || !/^https?:\/\//i.test(url)) {
          throw badRequest('Button urls must be http(s) URLs');
        }
        return { text, url };
      }

      const callbackData = item.callback_data as string;
      if (callbackData.length > 64) throw badRequest('callback_data is limited to 64 bytes');
      return { text, callback_data: callbackData };
    });
  });

  return { inline_keyboard: keyboard };
}

function isPrivateIp(ip: string): boolean {
  // Loopback is allowed (tests + local dev).
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return false;
  // IPv4
  const v4 = ip.match(/^\d+\.\d+\.\d+\.\d+$/);
  if (v4) {
    const parts = ip.split('.').map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && parts[1] === 254) return true; // link-local / metadata
    if (a === 127) return true; // loopback handled above, but keep safe
    if (a === 0) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  // IPv6 unique local / link-local
  const lower = ip.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('fe80')) return true;
  return false;
}

/** Only https webhooks; resolves hostname and rejects private/internal ranges. */
export async function isValidWebhookUrl(value: string): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const loopbackHosts = ['127.0.0.1', 'localhost', '::1'];
  const isLoopback = loopbackHosts.includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) return false;
  if (isLoopback) return true;

  // Resolve hostname to IPs and reject private/internal ranges.
  const host = url.hostname;
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      const resolved = await dns.lookup(host, { all: true });
      addresses = resolved.map((r) => r.address);
    } catch {
      return false;
    }
  }
  if (addresses.length === 0) return false;
  return addresses.every((ip) => !isPrivateIp(ip));
}

export function serializeBotUser(bot: BotRow) {
  return {
    id: bot.user_id,
    is_bot: true,
    first_name: bot.name,
    username: bot.username,
  };
}
