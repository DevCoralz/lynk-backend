import { processDueScheduled } from '../modules/scheduled/service.js';

export async function runScheduledMessagesWorker(intervalMs = 30_000): Promise<NodeJS.Timeout> {
  const tick = async () => {
    try {
      await processDueScheduled();
    } catch {
      // swallow; logged by caller if needed
    }
  };
  await tick();
  return setInterval(tick, intervalMs);
}
