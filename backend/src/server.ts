import { buildApp } from './app.js';
import { config } from './shared/config.js';
import { closePools } from './shared/db/pool.js';
import { attachRealtime } from './shared/realtime/socket.js';
import { startWorkers } from './workers/index.js';

const app = await buildApp();
// Socket.IO shares the HTTP server, so chat works on the same port as the API.
const io = attachRealtime(app);

// Scheduled sends and webhook retries only run in the API process, and only
// here: a test or a one-off script that builds the app gets no timers.
const workers = startWorkers(app.log);

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  await workers.stop();
  await closePools();
  process.exit(1);
}

let shuttingDown = false;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;

    void (async () => {
      app.log.info(`${signal} received, shutting down`);
      // Stop background work first so no tick starts while the app is closing,
      // and wait for the tick already running to finish.
      await workers.stop();
      await io.close();
      await app.close();
      await closePools();
      process.exit(0);
    })();
  });
}
