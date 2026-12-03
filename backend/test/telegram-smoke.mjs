/**
 * Live storage round-trip against the real Telegram channel.
 * Needs TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_SESSION and
 * TELEGRAM_CHANNEL (or TELEGRAM_CHANNEL_ID). No database is touched;
 * dummy URLs only satisfy config so the storage client can load.
 *
 *   npm run build && node test/telegram-smoke.mjs
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

process.env.DATABASE_URL ??= 'postgres://x:x@127.0.0.1:1/x';
process.env.APP_DATABASE_URL ??= 'postgres://x:x@127.0.0.1:1/x';
process.env.JWT_SECRET ??= 'smoke_only_secret_0123456789_01234567';

const { isTelegramConfigured, uploadToChannel, downloadFromChannel, deleteFromChannel } =
  await import('../dist/services/telegram.js');

assert.ok(isTelegramConfigured(), 'Telegram storage is not configured');

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const data = randomBytes(24 * 1024);
const fileName = `lynk-smoke-${Date.now()}.bin`;

let id;
try {
  console.log(`uploading ${data.length} bytes...`);
  id = await uploadToChannel(data, fileName, 'application/octet-stream');
  console.log(`uploaded as message ${id}`);

  const downloaded = await downloadFromChannel(id);
  assert.equal(downloaded.length, data.length, 'downloaded size differs');
  assert.equal(sha(downloaded), sha(data), 'downloaded bytes differ');
  console.log('download matches byte-for-byte');

  await deleteFromChannel(id);
  console.log('deleted from the channel');

  let stillThere = true;
  try {
    const after = await downloadFromChannel(id);
    stillThere = after !== null;
  } catch (error) {
    stillThere = false;
    console.log(`after delete -> ${error.code ?? error.message}`);
  }
  console.log(stillThere ? 'note: message still readable after delete' : 'delete confirmed');
} finally {
  if (id !== undefined) await deleteFromChannel(id).catch(() => undefined);
}

console.log('TELEGRAM_STORAGE_OK');
