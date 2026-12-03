import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, forbidden } from '../../shared/lib/errors.js';
import { authMiddleware, currentUser, requireRole } from '../../shared/middleware/auth.js';
import { requireProfileSetup } from '../../shared/middleware/profile.js';
import {
  createWallet, listWallets, getWallet, listTransactions, setPin,
  send, estimateFee, getRate, depositAddress, freezeWallet, adminWalletView,
  handleChainWebhook,
} from './service.js';
import { enforceLimit, walletSendLimiter } from '../../services/rate-limit.js';

const walletIdSchema = z.string().uuid('Not a valid wallet id');
const userIdSchema = z.string().uuid('Not a valid user id');

export async function walletRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.post('/wallets', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = z.object({ chain: z.string().trim().min(1) }).parse(request.body);
    const wallet = await createWallet(user_id, body.chain);
    return reply.status(201).send({ wallet });
  });

  app.get('/wallets', async (request, reply) => {
    const { user_id } = currentUser(request);
    const wallets = await listWallets(user_id);
    return reply.send({ wallets });
  });

  app.get('/wallets/:id', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const wallet = await getWallet(user_id, params.id);
    return reply.send({ wallet });
  });

  app.get('/wallets/:id/transactions', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const query = z.object({
      asset: z.string().optional(),
      direction: z.enum(['in', 'out']).optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      cursor: z.string().uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }).parse(request.query);
    const txs = await listTransactions(user_id, params.id, query);
    return reply.send({ transactions: txs });
  });

  app.post('/wallets/:id/deposit-address', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const res = await depositAddress(params.id, user_id);
    return reply.send(res);
  });

  app.post('/wallets/:id/estimate-fee', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const body = z.object({ asset: z.string().optional(), to: z.string().optional(), amount: z.number().optional() }).parse(request.body ?? {});
    const res = await estimateFee(params.id, user_id);
    return reply.send(res);
  });

  app.get('/wallets/:id/rate', async (request, reply) => {
    const query = z.object({ asset: z.string(), fiat: z.string() }).parse(request.query);
    const res = await getRate(query.asset, query.fiat);
    return reply.send(res);
  });

  app.post('/wallets/:id/send', async (request, reply) => {
    const { user_id } = currentUser(request);
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const body = z.object({
      to: z.string().trim().min(1),
      asset: z.string().trim().min(1),
      amount: z.number(),
      pin: z.string().optional(),
      idempotency_key: z.string().trim().min(1).max(128).optional(),
    }).parse(request.body);

    enforceLimit(walletSendLimiter, params.id, 'Too many sends for this wallet');

    const result = await send(user_id, params.id, body);
    return reply.status(201).send(result);
  });

  app.post('/payments/attach', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = z.object({ conversation_id: z.string().uuid(), wallet_transaction_id: z.string().uuid() }).parse(request.body);
    // verify tx ownership
    const { rows: txRows } = await (await import('../../shared/db/pool.js')).systemPool.query(
      `SELECT t.id, w.user_id FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id WHERE t.id = $1`,
      [body.wallet_transaction_id],
    );
    if (!txRows[0] || txRows[0].user_id !== user_id) throw forbidden('Transaction not found');
    await (await import('../conversations/service.js')).assertParticipant(user_id, body.conversation_id);
    // create a message bubble
    const msg = await (await import('../conversations/service.js')).sendMessage(user_id, body.conversation_id, '', null);
    await (await import('../../shared/db/pool.js')).systemPool.query(
      `INSERT INTO payment_messages (message_id, wallet_transaction_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [msg.message_id, body.wallet_transaction_id],
    );
    return reply.status(201).send({ message: msg, wallet_transaction_id: body.wallet_transaction_id });
  });

  app.post('/wallets/pin', async (request, reply) => {
    const { user_id } = currentUser(request);
    const body = z.object({ pin: z.string().min(4).max(16) }).parse(request.body);
    await setPin(user_id, body.pin);
    return reply.status(204).send();
  });

  app.post('/wallets/:id/freeze', async (request, reply) => {
    // admin only
    const { user_id, role } = currentUser(request);
    if (role !== 'admin') throw forbidden('Admin role required');
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const body = z.object({ frozen: z.boolean(), reason: z.string().optional() }).parse(request.body);
    await freezeWallet(user_id, params.id, body.frozen, body.reason);
    return reply.status(204).send();
  });
}

// Admin routes registered separately? Add here with /admin prefix? Spec /admin/wallets. We'll register admin endpoints in same module under /admin.
export async function adminWalletRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  app.addHook('preHandler', requireProfileSetup);

  app.get('/admin/wallets/:user_id', async (request, reply) => {
    const { user_id: actor, role } = currentUser(request);
    if (role !== 'admin') throw forbidden('Admin role required');
    const params = z.object({ user_id: userIdSchema }).parse(request.params);
    const wallets = await adminWalletView(actor, params.user_id);
    return reply.send({ wallets });
  });

  app.post('/admin/wallets/:id/freeze', async (request, reply) => {
    const { user_id: actor, role } = currentUser(request);
    if (role !== 'admin') throw forbidden('Admin role required');
    const params = z.object({ id: walletIdSchema }).parse(request.params);
    const body = z.object({ frozen: z.boolean(), reason: z.string().optional() }).parse(request.body);
    await freezeWallet(actor, params.id, body.frozen, body.reason);
    return reply.status(204).send();
  });
}

// Webhook endpoint (internal) - registered separately without auth.
export async function chainWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.post('/webhooks/chain/:chain', async (request, reply) => {
    const params = z.object({ chain: z.string() }).parse(request.params);
    await handleChainWebhook(params.chain, request.body);
    return reply.status(204).send();
  });
}