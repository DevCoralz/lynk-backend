import type { FastifyBaseLogger } from 'fastify';
import { config } from '../shared/config.js';
import { processDueScheduled } from '../modules/scheduled/service.js';
import { Worker } from './runtime.js';
import { retryPendingWebhooks } from './webhook-delivery.js';

export type WorkerRuntime = {
  workers: Worker[];
  stop: () => Promise<void>;
};

/**
 * Starts the in-process background workers. Only the HTTP server calls this:
 * tests build the app directly, so nothing here runs (or touches the DB) there.
 */
export function startWorkers(logger: FastifyBaseLogger): WorkerRuntime {
  if (!config.workers.enabled) {
    logger.info('background workers disabled (WORKERS_ENABLED=false)');
    return { workers: [], stop: async () => undefined };
  }

  const workers = [
    new Worker({
      name: 'scheduled-messages',
      intervalMs: config.workers.scheduledMessagesIntervalMs,
      logger,
      run: async () => {
        const result = await processDueScheduled();
        if (result.processed > 0) {
          logger.info(result, 'processed due scheduled messages');
        }
      },
    }),
    new Worker({
      name: 'webhook-delivery',
      intervalMs: config.workers.webhookRetryIntervalMs,
      logger,
      run: async () => {
        const result = await retryPendingWebhooks();
        if (result.attempted > 0) {
          logger.info(result, 'retried undelivered bot webhooks');
        }
      },
    }),
  ];

  for (const worker of workers) worker.start();
  logger.info(
    { workers: workers.map((worker) => worker.status()) },
    'background workers started',
  );

  return {
    workers,
    stop: async () => {
      await Promise.all(workers.map((worker) => worker.stop()));
      logger.info('background workers stopped');
    },
  };
}
