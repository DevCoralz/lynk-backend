import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import multipart from '@fastify/multipart';
import { config } from './shared/config.js';
import { systemPool } from './shared/db/pool.js';
import { HttpError } from './shared/lib/errors.js';
import { workersHealthy, workerStatus } from './workers/runtime.js';
import { ERROR_CODES } from './shared/error-codes.js';
import { adminRoutes } from './modules/admin/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { botApiRoutes } from './modules/bots/api.js';
import { botAutomationRoutes } from './modules/automation/routes.js';
import { botRoutes } from './modules/bots/routes.js';
import { channelRoutes } from './modules/channels/routes.js';
import { contactsRoutes } from './modules/contacts/routes.js';
import { conversationRoutes } from './modules/conversations/routes.js';
import { groupRoutes } from './modules/groups/routes.js';
import { mediaRoutes } from './modules/media/routes.js';
import { reactionRoutes } from './modules/reactions/routes.js';
import { settingsRoutes } from './modules/settings/routes.js';
import { scheduledRoutes } from './modules/scheduled/routes.js';
import { statusRoutes } from './modules/status/routes.js';
import { userRoutes } from './modules/users/routes.js';
import { walletRoutes, adminWalletRoutes, chainWebhookRoutes } from './modules/wallets/routes.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.isProduction ? 'info' : 'debug',
      // Never let an Authorization header reach the logs.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    trustProxy: true,
    bodyLimit: 1_048_576,
  });

  // Some clients send JSON content-type with an empty body (e.g. DELETE /users/me); treat that as no body.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    (request as any).rawBody = typeof body === 'string' ? body : '';
    if (typeof body === 'string' && body.trim() === '') {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(body as string));
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  await app.register(helmet, { contentSecurityPolicy: false });

  await app.register(cors, {
    // Explicit allowlist only; never reflect arbitrary origins.
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Set-Cookie'],
    maxAge: 86_400,
  });

  // Loose global throttle; auth routes set tighter per-endpoint limits.
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: () => ({
      error: {
        code: ERROR_CODES.TOO_MANY_REQUESTS,
      },
    }),
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({
        error: { code: error.code, details: error.details },
      });
    }

    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          details: error.issues.map((issue) => ({
            path: issue.path.join('.') || null,
            message: issue.message,
          })),
        },
      });
    }

    const httpish = error as { statusCode?: number; code?: string; message?: string };
    if (httpish.statusCode && httpish.statusCode < 500) {
      return reply.status(httpish.statusCode).send({
        error: {
          code: httpish.code ?? ERROR_CODES.ERROR,
        },
      });
    }

    // Keep the stack in the log so a 500 can be traced from the output.
    const failure = error as Error;
    request.log.error(
      { err: { message: failure.message, stack: failure.stack } },
      'unhandled request error',
    );
    return reply.status(500).send({
      error: { code: ERROR_CODES.INTERNAL_ERROR },
    });
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send({
      error: { code: ERROR_CODES.NOT_FOUND },
    }),
  );

  // Liveness: the process is up and answering. `status` is degraded (still
  // 200) when a background worker is stopped or its last tick failed.
  app.get('/health', async () => ({
    status: workersHealthy() ? 'ok' : 'degraded',
    service: 'lynk-backend',
    version: '0.1.0',
    uptime: Math.round(process.uptime()),
    workers: workerStatus(),
  }));

  // Readiness: can this instance actually do work right now (DB reachable,
  // background workers healthy)? A load balancer should take it out on 503.
  app.get('/ready', async (request, reply) => {
    let database = false;
    try {
      await systemPool.query('SELECT 1');
      database = true;
    } catch (error) {
      request.log.error(
        { err: error instanceof Error ? error.message : String(error) },
        'readiness database check failed',
      );
    }

    const workers = workersHealthy();
    const ready = database && workers;
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      database,
      workers: workerStatus(),
    });
  });

  await app.register(multipart, { limits: { fileSize: config.mediaMaxBytes } });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(channelRoutes);
      await api.register(contactsRoutes);
      await api.register(settingsRoutes);
      await api.register(statusRoutes);
      await api.register(userRoutes);
      await api.register(conversationRoutes);
      await api.register(scheduledRoutes);
      await api.register(groupRoutes);
      await api.register(mediaRoutes);
      await api.register(reactionRoutes);
      await api.register(botRoutes);
      await api.register(botAutomationRoutes);
      await api.register(botApiRoutes);
      await api.register(adminRoutes);
      await api.register(walletRoutes);
      await api.register(adminWalletRoutes);
      await api.register(chainWebhookRoutes);
    },
    { prefix: '/api/v1' },
  );

  return app;
}
