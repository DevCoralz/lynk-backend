/**
 * One-time interactive login that prints a StringSession for the media
 * storage account. Run locally (not in CI):
 *
 *   TELEGRAM_API_ID=123 TELEGRAM_API_HASH=abc node scripts/telegram-login.mjs
 *
 * Paste the printed session into TELEGRAM_SESSION. Treat it like a password.
 */
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH;

if (!apiId || !apiHash) {
  console.error('Set TELEGRAM_API_ID and TELEGRAM_API_HASH first.');
  process.exit(1);
}

const rl = createInterface({ input, output });
const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
  connectionRetries: 5,
});

await client.start({
  phoneNumber: () => rl.question('Phone number (international format): '),
  password: () => rl.question('Two-factor password (blank if none): '),
  phoneCode: () => rl.question('Login code from Telegram: '),
  onError: (error) => console.error(error),
});

console.log('\nTELEGRAM_SESSION=' + client.session.save());
console.log('\nStore it in backend/.env and never commit it.');
await client.disconnect();
rl.close();
