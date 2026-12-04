/**
 * Shared lifecycle for background workers.
 *
 * A worker never overlaps itself: if a tick is still running when the interval
 * fires, that tick is skipped. `stop()` waits for the tick in flight, so
 * shutdown does not cut a send or a webhook delivery in half. Every worker
 * records its state in a process-wide registry that `/health` and `/ready`
 * read, which is what makes "the workers are actually running" observable.
 */

export type WorkerStatus = {
  name: string;
  intervalMs: number;
  running: boolean;
  ticks: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
};

export type WorkerLogger = {
  info: (fields: object, message: string) => void;
  error: (fields: object, message: string) => void;
};

type WorkerOptions = {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
  logger: WorkerLogger;
};

const registry = new Map<string, Worker>();

export class Worker {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private state: WorkerStatus;

  constructor(private readonly options: WorkerOptions) {
    this.state = {
      name: options.name,
      intervalMs: options.intervalMs,
      running: false,
      ticks: 0,
      lastStartedAt: null,
      lastFinishedAt: null,
      lastError: null,
    };
  }

  /** Starts the interval and runs one tick immediately, so a freshly booted
   * process does not wait a full interval to pick up overdue work. */
  start(): void {
    if (this.state.running) return;
    this.state.running = true;
    registry.set(this.options.name, this);

    this.timer = setInterval(() => {
      void this.tick();
    }, this.options.intervalMs);
    // Never keep the process alive just to run a timer.
    this.timer.unref();

    void this.tick();
  }

  /** Stops the timer and waits for the current tick (if any) to finish. */
  async stop(): Promise<void> {
    this.state.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.inFlight?.catch(() => undefined);
  }

  status(): WorkerStatus {
    return { ...this.state };
  }

  private tick(): Promise<void> {
    if (this.inFlight) return this.inFlight;

    this.state.lastStartedAt = new Date().toISOString();
    this.inFlight = (async () => {
      try {
        await this.options.run();
        this.state.lastError = null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.lastError = message;
        this.options.logger.error(
          {
            worker: this.options.name,
            err: { message, stack: error instanceof Error ? error.stack : undefined },
          },
          'background worker tick failed',
        );
      } finally {
        this.state.ticks += 1;
        this.state.lastFinishedAt = new Date().toISOString();
        this.inFlight = null;
      }
    })();

    return this.inFlight;
  }
}

/** Snapshot for health endpoints. Empty when no worker has been started. */
export function workerStatus(): WorkerStatus[] {
  return [...registry.values()]
    .map((worker) => worker.status())
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Healthy means every registered worker is running and its last tick did not
 * fail. A worker that recovers on the next tick clears its own error. */
export function workersHealthy(): boolean {
  return [...registry.values()].every((worker) => {
    const status = worker.status();
    return status.running && status.lastError === null;
  });
}
