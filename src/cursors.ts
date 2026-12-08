import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SNOWFLAKE = /^\d{17,20}$/;

export interface CursorFile {
  version: 1;
  channels: Record<string, string>;
}

export function compareSnowflake(left: string, right: string): number {
  if (left === right) return 0;
  return BigInt(left) < BigInt(right) ? -1 : 1;
}

export function parseCursors(raw: unknown): CursorFile {
  const channels: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { version: 1, channels };
  const value = (raw as { channels?: unknown }).channels;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { version: 1, channels };
  for (const [channelId, messageId] of Object.entries(value)) {
    if (!SNOWFLAKE.test(channelId) || typeof messageId !== 'string' || !SNOWFLAKE.test(messageId)) continue;
    channels[channelId] = messageId;
  }
  return { version: 1, channels };
}

/** Per-channel last handled message. The id only moves forward. */
export class JsonCursorStore {
  private channels: Record<string, string> = {};
  private loaded = false;

  constructor(private readonly filePath: string) {}

  get(channelId: string): string | undefined {
    this.ensure();
    return this.channels[channelId];
  }

  /** Returns true when the stored id changes. */
  advance(channelId: string, messageId: string): boolean {
    if (!SNOWFLAKE.test(channelId) || !SNOWFLAKE.test(messageId)) return false;
    this.ensure();
    const current = this.channels[channelId];
    if (current && compareSnowflake(messageId, current) <= 0) return false;
    this.channels[channelId] = messageId;
    this.write();
    return true;
  }

  private ensure(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const text = readFileSync(this.filePath, 'utf8');
      this.channels = parseCursors(JSON.parse(text) as unknown).channels;
    } catch (error) {
      const code = typeof error === 'object' && error && 'code' in error ? (error as { code?: string }).code : undefined;
      if (code === 'ENOENT') {
        this.channels = {};
        return;
      }
      throw error;
    }
  }

  private write(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    const payload: CursorFile = { version: 1, channels: this.channels };
    writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.filePath);
  }
}
