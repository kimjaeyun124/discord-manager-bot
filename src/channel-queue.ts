import { rateLimitDelayMs } from './limits.js';

export interface ChannelSendQueueOptions {
  /** Minimum gap between sends that land in the same channel. */
  intervalMs: number;
  maxRateRetries: number;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * One chain per destination channel. Tasks start in enqueue order, and a failure
 * does not cancel the messages waiting behind them. A 429 waits out retry_after
 * and tries the same send again.
 */
export class ChannelSendQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly nextAt = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: ChannelSendQueueOptions) {
    this.now = options.now ?? Date.now;
  }

  run<T>(channelId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(channelId) ?? Promise.resolve();
    const run = previous.then(() => this.execute(channelId, task));
    this.tails.set(
      channelId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private async execute<T>(channelId: string, task: () => Promise<T>): Promise<T> {
    let attempt = 0;
    for (;;) {
      const wait = Math.max(0, (this.nextAt.get(channelId) ?? 0) - this.now());
      if (wait > 0) await this.options.sleep(wait);
      try {
        const result = await task();
        this.nextAt.set(channelId, this.now() + this.options.intervalMs);
        return result;
      } catch (error) {
        const delay = rateLimitDelayMs(error);
        attempt += 1;
        if (delay === null || attempt > this.options.maxRateRetries) throw error;
        this.nextAt.set(channelId, this.now() + delay);
        await this.options.sleep(delay);
      }
    }
  }
}

/** Runs whole-message routing in arrival order so later messages cannot overtake earlier ones. */
export class OrderedTasks {
  private tail: Promise<void> = Promise.resolve();

  submit(task: () => Promise<void>): Promise<void> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
