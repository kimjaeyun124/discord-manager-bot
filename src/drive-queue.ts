import { DriveError, type DriveStoredFile, type DriveUploadJob } from './drive.js';
import { publicError } from './logger.js';

export interface DriveUploader {
  uploadFromUrl(job: DriveUploadJob): Promise<DriveStoredFile>;
}

export interface DriveQueueOptions {
  concurrency: number;
  maxAttempts: number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

function backoffMs(attempt: number, retryAfter: number | undefined, random: () => number): number {
  if (retryAfter !== undefined && retryAfter > 0) return Math.min(retryAfter, 60_000);
  const base = 1000 * 2 ** (attempt - 1);
  return base + Math.floor(random() * 250);
}

/**
 * Bounded background uploads. A slot is released during backoff so one failing
 * file does not hold up the rest of the queue.
 */
export class DriveUploadQueue {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly uploader: DriveUploader,
    private readonly options: DriveQueueOptions,
  ) {}

  enqueue(job: DriveUploadJob): Promise<DriveStoredFile> {
    return this.run(job);
  }

  private acquire(): Promise<void> {
    if (this.active < this.options.concurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active -= 1;
    const next = this.waiters.shift();
    if (next) next();
  }

  private async run(job: DriveUploadJob): Promise<DriveStoredFile> {
    let lastMessage = 'drive upload failed';
    for (let attempt = 1; attempt <= this.options.maxAttempts; attempt += 1) {
      await this.acquire();
      try {
        const stored = await this.uploader.uploadFromUrl(job);
        this.release();
        return stored;
      } catch (error) {
        lastMessage = publicError(error);
        const retryable = !(error instanceof DriveError) || error.retryable;
        const retryAfter = error instanceof DriveError ? error.retryAfterMs : undefined;
        this.release();
        if (!retryable || attempt === this.options.maxAttempts) throw new DriveError(lastMessage, false);
        await this.options.sleep(backoffMs(attempt, retryAfter, this.options.random));
      }
    }
    throw new DriveError(lastMessage, false);
  }
}
