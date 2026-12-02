import { buildApp } from './app.js';
import { config } from './config.js';
import { closePools } from './db/pool.js';

const app = await buildApp();

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void (async () => {
      app.log.info(`${signal} received, shutting down`);
      await app.close();
      await closePools();
      process.exit(0);
    })();
  });
}
