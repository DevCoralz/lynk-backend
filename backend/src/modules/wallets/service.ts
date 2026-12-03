import { randomBytes, createCipheriv, createDecipheriv, scryptSync } from 'node:crypto';
import { systemPool, withUser } from '../../shared/db/pool.js';
import { badRequest, forbidden, notFound, conflict } from '../../shared/lib/errors.js';
import { hashPassword, verifyPassword } from '../../shared/lib/password.js';

function encKey(): Buffer {
  const hex = process.env.WALLET_ENCRYPTION_KEY;
  if (hex && /^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
  return scryptSync('lynk-dev-wallet-key', 'lynk-wallet-salt', 32);
}

export function encryptPrivateKey(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
}

export function decryptPrivateKey(blob: string): string {
  const parts = blob.split(':');
  const ivHex = parts[0]!;
  const tagHex = parts[1]!;
  const ctHex = parts[2]!;
  const decipher = createDecipheriv('aes-256-gcm', encKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const pt = Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]);
  return pt.toString('utf8');
}

export type WalletRow = {
  id: string;
  user_id: string;
  chain: string;
  address: string;
  encrypted_private_key: string;
  derivation_path: string | null;
  label: string | null;
  is_primary: boolean;
  is_frozen: boolean;
  frozen_reason: string | null;
  created_at: Date;
};

const WALLET_COLUMNS = 'id, user_id, chain, address, encrypted_private_key, derivation_path, label, is_primary, is_frozen, frozen_reason, created_at';

function genAddress(chain: string): string {
  const raw = randomBytes(20).toString('hex');
  if (chain.toLowerCase().startsWith('eth') || chain.toLowerCase() === 'evm') return '0x' + raw;
  return raw;
}

function genPrivateKey(): string {
  return randomBytes(32).toString('hex');
}

export async function createWallet(userId: string, chain: string): Promise<WalletRow> {
  if (!chain) throw badRequest('chain is required');
  const pk = genPrivateKey();
  const enc = encryptPrivateKey(pk);
  const address = genAddress(chain);
  const path = `m/44'/0'/0'/0/0`;

  // set primary if first wallet
  const { rows: existing } = await systemPool.query('SELECT count(*)::int AS c FROM wallets WHERE user_id = $1', [userId]);
  const isPrimary = (existing[0]?.c ?? 0) === 0;

  const { rows } = await systemPool.query(
    `INSERT INTO wallets (user_id, chain, address, encrypted_private_key, derivation_path, is_primary)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${WALLET_COLUMNS}`,
    [userId, chain, address, enc, path, isPrimary],
  );
  return rows[0] as WalletRow;
}

export async function listWallets(userId: string): Promise<any[]> {
  const { rows } = await systemPool.query(
    `SELECT ${WALLET_COLUMNS} FROM wallets WHERE user_id = $1 ORDER BY is_primary DESC, created_at ASC`,
    [userId],
  );
  // attach balances
  const result = [];
  for (const w of rows) {
    const { rows: bals } = await systemPool.query(
      'SELECT asset_symbol, balance, updated_at FROM wallet_balances WHERE wallet_id = $1',
      [w.id],
    );
    result.push({ ...serializeWallet(w), balances: bals });
  }
  return result;
}

export function serializeWallet(w: WalletRow) {
  return {
    id: w.id,
    user_id: w.user_id,
    chain: w.chain,
    address: w.address,
    label: w.label,
    is_primary: w.is_primary,
    is_frozen: w.is_frozen,
    frozen_reason: w.frozen_reason,
    created_at: w.created_at,
  };
}

export async function getWallet(userId: string, walletId: string): Promise<any> {
  const { rows } = await systemPool.query(
    `SELECT ${WALLET_COLUMNS} FROM wallets WHERE id = $1 AND user_id = $2`,
    [walletId, userId],
  );
  if (!rows[0]) throw notFound('Wallet not found');
  const w = rows[0] as WalletRow;
  const { rows: bals } = await systemPool.query(
    'SELECT asset_symbol, balance, updated_at FROM wallet_balances WHERE wallet_id = $1',
    [walletId],
  );
  return { ...serializeWallet(w), balances: bals, qr_address: w.address };
}

export async function listTransactions(userId: string, walletId: string, filters: any): Promise<any[]> {
  // ownership
  const { rows: own } = await systemPool.query('SELECT id FROM wallets WHERE id = $1 AND user_id = $2', [walletId, userId]);
  if (!own[0]) throw notFound('Wallet not found');

  const params: unknown[] = [walletId];
  let sql = `SELECT * FROM wallet_transactions WHERE wallet_id = $1`;
  if (filters.asset) { params.push(filters.asset); sql += ` AND asset_symbol = $${params.length}`; }
  if (filters.direction) { params.push(filters.direction); sql += ` AND direction = $${params.length}`; }
  if (filters.from) { params.push(filters.from); sql += ` AND created_at >= $${params.length}`; }
  if (filters.to) { params.push(filters.to); sql += ` AND created_at <= $${params.length}`; }
  if (filters.cursor) {
    params.push(filters.cursor);
    sql += ` AND created_at < (SELECT created_at FROM wallet_transactions WHERE id = $${params.length})`;
  }
  sql += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1}`;
  params.push(filters.limit ?? 50);
  const { rows } = await systemPool.query(sql, params);
  return rows;
}

export async function setPin(userId: string, pin: string): Promise<void> {
  if (!pin || pin.length < 4) throw badRequest('PIN must be at least 4 characters');
  const hash = await hashPassword(pin);
  await systemPool.query(
    `INSERT INTO wallet_pins (user_id, pin_hash, failed_attempts, locked_until, updated_at)
     VALUES ($1,$2,0,NULL,now())
     ON CONFLICT (user_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, failed_attempts = 0, locked_until = NULL, updated_at = now()`,
    [userId, hash],
  );
}

async function verifyPin(userId: string, pin: string): Promise<void> {
  const { rows } = await systemPool.query('SELECT pin_hash, failed_attempts, locked_until FROM wallet_pins WHERE user_id = $1', [userId]);
  if (!rows[0]) throw badRequest('Set a wallet PIN first');
  const rec = rows[0];
  if (rec.locked_until && new Date(rec.locked_until).getTime() > Date.now()) {
    throw forbidden('Wallet PIN is locked. Try again later.');
  }
  const ok = await verifyPassword(pin, rec.pin_hash);
  if (!ok) {
    const attempts = (rec.failed_attempts ?? 0) + 1;
    let lockedUntil = null;
    if (attempts >= 5) lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    await systemPool.query(
      'UPDATE wallet_pins SET failed_attempts = $2, locked_until = $3, updated_at = now() WHERE user_id = $1',
      [userId, attempts, lockedUntil],
    );
    throw forbidden('Invalid wallet PIN');
  }
  await systemPool.query('UPDATE wallet_pins SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE user_id = $1', [userId]);
}

export async function send(
  userId: string,
  walletId: string,
  input: { to: string; asset: string; amount: number; pin?: string; idempotency_key?: string },
): Promise<any> {
  // ownership
  const { rows: own } = await systemPool.query('SELECT * FROM wallets WHERE id = $1 AND user_id = $2', [walletId, userId]);
  if (!own[0]) throw notFound('Wallet not found');
  const wallet = own[0] as WalletRow;
  if (wallet.is_frozen) throw forbidden('Wallet is frozen');

  // rate limit handled in route

  // idempotency
  if (input.idempotency_key) {
    const { rows: existing } = await systemPool.query(
      'SELECT * FROM wallet_transactions WHERE wallet_id = $1 AND idempotency_key = $2',
      [walletId, input.idempotency_key],
    );
    if (existing[0]) return { transaction: existing[0], idempotent: true };
  }

  const asset = input.asset || wallet.chain;
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('amount must be positive');

  // PIN verification if a pin is set
  const { rows: pinRows } = await systemPool.query('SELECT 1 FROM wallet_pins WHERE user_id = $1', [userId]);
  if (pinRows.length) {
    if (!input.pin) throw badRequest('Wallet PIN is required');
    await verifyPin(userId, input.pin);
  }

  // balance check
  const { rows: balRows } = await systemPool.query(
    'SELECT balance FROM wallet_balances WHERE wallet_id = $1 AND asset_symbol = $2',
    [walletId, asset],
  );
  const balance = Number(balRows[0]?.balance ?? 0);
  if (balance < amount) throw badRequest('Insufficient balance');

  // resolve recipient
  let counterpartyAddress: string | null = null;
  let counterpartyUserId: string | null = null;
  let internalRecipientWalletId: string | null = null;
  const to = input.to.trim();
  if (to.startsWith('@')) {
    const username = to.slice(1).toLowerCase();
    const { rows: users } = await systemPool.query('SELECT id FROM users WHERE lower(username) = $1', [username]);
    if (!users[0]) throw notFound('Recipient user not found');
    counterpartyUserId = users[0].id;
    // find recipient wallet on same chain
    const { rows: rw } = await systemPool.query(
      'SELECT id, address FROM wallets WHERE user_id = $1 AND chain = $2 LIMIT 1',
      [counterpartyUserId, wallet.chain],
    );
    if (rw[0]) {
      internalRecipientWalletId = rw[0].id;
      counterpartyAddress = rw[0].address;
    } else {
      throw badRequest('Recipient has no wallet on this chain');
    }
  } else {
    counterpartyAddress = to;
  }

  const client = await systemPool.connect();
  try {
    await client.query('BEGIN');
    // debit sender
    await client.query(
      `INSERT INTO wallet_balances (wallet_id, asset_symbol, balance, updated_at)
       VALUES ($1,$2,0,now())
       ON CONFLICT (wallet_id, asset_symbol) DO NOTHING`,
      [walletId, asset],
    );
    await client.query(
      `UPDATE wallet_balances SET balance = balance - $2, updated_at = now()
       WHERE wallet_id = $1 AND asset_symbol = $3`,
      [walletId, amount, asset],
    );

    // credit recipient if internal
    if (internalRecipientWalletId) {
      await client.query(
        `INSERT INTO wallet_balances (wallet_id, asset_symbol, balance, updated_at)
         VALUES ($1,$2,0,now())
         ON CONFLICT (wallet_id, asset_symbol) DO NOTHING`,
        [internalRecipientWalletId, asset],
      );
      await client.query(
        `UPDATE wallet_balances SET balance = balance + $2, updated_at = now()
         WHERE wallet_id = $1 AND asset_symbol = $3`,
        [internalRecipientWalletId, amount, asset],
      );
    }

    const { rows: txRows } = await client.query(
      `INSERT INTO wallet_transactions
         (wallet_id, direction, counterparty_address, counterparty_user_id, asset_symbol, amount, chain_tx_hash, status, fee, idempotency_key, confirmed_at)
       VALUES ($1,'out',$2,$3,$4,$5,$6,'confirmed',0,$7,now())
       RETURNING *`,
      [walletId, counterpartyAddress, counterpartyUserId, asset, amount, '0x' + randomBytes(32).toString('hex'), input.idempotency_key ?? null],
    );
    const tx = txRows[0];

    if (internalRecipientWalletId) {
      await client.query(
        `INSERT INTO wallet_transactions
           (wallet_id, direction, counterparty_address, counterparty_user_id, asset_symbol, amount, chain_tx_hash, status, fee, confirmed_at)
         VALUES ($1,'in',$2,$3,$4,$5,$6,'confirmed',0,now())`,
        [internalRecipientWalletId, wallet.address, userId, asset, amount, tx.chain_tx_hash],
      );
    }

    // audit log
    await client.query(
      `INSERT INTO wallet_audit_log (actor_user_id, action, target_type, target_id, detail)
       VALUES ($1,'wallet.send','wallet',$2,$3)`,
      [userId, walletId, JSON.stringify({ to, asset, amount, tx_id: tx.id })],
    );

    await client.query('COMMIT');
    return { transaction: tx };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function estimateFee(walletId: string, userId: string): Promise<{ fee: number; asset: string }> {
  const { rows } = await systemPool.query('SELECT chain FROM wallets WHERE id = $1 AND user_id = $2', [walletId, userId]);
  if (!rows[0]) throw notFound('Wallet not found');
  return { fee: 0.01, asset: rows[0].chain };
}

export async function getRate(asset: string, fiat: string): Promise<{ rate: number }> {
  // cached stub
  return { rate: 1.0 };
}

export async function depositAddress(walletId: string, userId: string): Promise<{ address: string; memo: string | null }> {
  const { rows } = await systemPool.query('SELECT address FROM wallets WHERE id = $1 AND user_id = $2', [walletId, userId]);
  if (!rows[0]) throw notFound('Wallet not found');
  return { address: rows[0].address, memo: null };
}

export async function freezeWallet(actorUserId: string, walletId: string, freeze: boolean, reason?: string): Promise<void> {
  // admin only checked in route
  await systemPool.query(
    'UPDATE wallets SET is_frozen = $2, frozen_reason = $3, updated_at = now() WHERE id = $1',
    [walletId, freeze, reason ?? null],
  );
  await systemPool.query(
    `INSERT INTO wallet_audit_log (actor_user_id, action, target_type, target_id, detail)
     VALUES ($1,$2,'wallet',$3,$4)`,
    [actorUserId, freeze ? 'wallet.freeze' : 'wallet.unfreeze', walletId, JSON.stringify({ reason })],
  );
}

export async function adminWalletView(actorUserId: string, targetUserId: string): Promise<any> {
  const { rows: wallets } = await systemPool.query(
    `SELECT ${WALLET_COLUMNS} FROM wallets WHERE user_id = $1`,
    [targetUserId],
  );
  const result = [];
  for (const w of wallets) {
    const { rows: bals } = await systemPool.query('SELECT asset_symbol, balance, updated_at FROM wallet_balances WHERE wallet_id = $1', [w.id]);
    const { rows: txs } = await systemPool.query('SELECT * FROM wallet_transactions WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT 100', [w.id]);
    result.push({ ...serializeWallet(w as WalletRow), balances: bals, transactions: txs });
  }
  await systemPool.query(
    `INSERT INTO wallet_audit_log (actor_user_id, action, target_type, target_id, detail)
     VALUES ($1,'admin.wallet.view','user',$2,$3)`,
    [actorUserId, targetUserId, JSON.stringify({})],
  );
  return result;
}

export async function handleChainWebhook(chain: string, payload: any): Promise<void> {
  // Update tx status by chain_tx_hash if provided
  const hash = payload?.tx_hash ?? payload?.chain_tx_hash;
  const status = payload?.status ?? 'confirmed';
  if (hash) {
    await systemPool.query(
      `UPDATE wallet_transactions SET status = $1, confirmed_at = CASE WHEN $1 = 'confirmed' THEN now() ELSE confirmed_at END
       WHERE chain_tx_hash = $2`,
      [status, hash],
    );
  }
}
