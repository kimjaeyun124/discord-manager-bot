import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const HEARTBEAT_FILE = 'healthy';
export const HEARTBEAT_MAX_AGE_MS = 60_000;

export function heartbeatPath(dataDir: string): string {
  return path.join(dataDir, HEARTBEAT_FILE);
}

export function writeHeartbeat(filePath: string, now = new Date()): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${now.toISOString()}\n`, { mode: 0o600 });
}

export function clearHeartbeat(filePath: string): void {
  rmSync(filePath, { force: true });
}

export class HealthHeartbeat {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly filePath: string,
    private readonly intervalMs = 15_000,
  ) {}

  /** Rewrites the file while the gateway is ready, and removes it when the gateway is down. */
  start(isReady: () => boolean): void {
    this.stop();
    const beat = () => {
      if (isReady()) writeHeartbeat(this.filePath);
      else clearHeartbeat(this.filePath);
    };
    beat();
    this.timer = setInterval(beat, this.intervalMs);
    this.timer.unref?.();
  }

  markReady(): void {
    writeHeartbeat(this.filePath);
  }

  markDown(): void {
    clearHeartbeat(this.filePath);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    clearHeartbeat(this.filePath);
  }
}
