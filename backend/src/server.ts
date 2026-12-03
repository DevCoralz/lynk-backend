import { buildApp } from './app.js';
import { config } from './shared/config.js';
import { closePools } from './shared/db/pool.js';
import { attachRealtime } from './shared/realtime/socket.js';

const app = await buildApp();
// Socket.IO shares the HTTP server, so chat works on the same port as the API.
const io = attachRealtime(app);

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
      await io.close();
      await app.close();
      await closePools();
      process.exit(0);
    })();
  });
}
