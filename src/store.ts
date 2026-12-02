import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { GuildLayout } from './layout.js';
import { CONTENT_TYPES, type ChannelMap, type ContentType } from './types.js';

const SNOWFLAKE = /^\d{17,20}$/;

export interface ChannelStoreFile {
  version: 1;
  guilds: Record<string, GuildLayout>;
}

function emptyStore(): ChannelStoreFile {
  return { version: 1, guilds: {} };
}

function isContentType(value: string): value is ContentType {
  return (CONTENT_TYPES as readonly string[]).includes(value);
}

function readChannels(value: unknown): ChannelMap {
  const channels: ChannelMap = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return channels;
  for (const [key, id] of Object.entries(value)) {
    if (!isContentType(key) || typeof id !== 'string' || !SNOWFLAKE.test(id)) continue;
    channels[key] = id;
  }
  return channels;
}

export function parseStore(raw: unknown): ChannelStoreFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyStore();
  const guildsValue = (raw as { guilds?: unknown }).guilds;
  if (!guildsValue || typeof guildsValue !== 'object' || Array.isArray(guildsValue)) return emptyStore();
  const guilds: Record<string, GuildLayout> = {};
  for (const [guildId, layout] of Object.entries(guildsValue)) {
    if (!SNOWFLAKE.test(guildId) || !layout || typeof layout !== 'object' || Array.isArray(layout)) continue;
    const categoryId = (layout as { categoryId?: unknown }).categoryId;
    if (typeof categoryId !== 'string' || !SNOWFLAKE.test(categoryId)) continue;
    guilds[guildId] = { categoryId, channels: readChannels((layout as { channels?: unknown }).channels) };
  }
  return { version: 1, guilds };
}

export class JsonChannelStore {
  constructor(private readonly filePath: string) {}

  read(): ChannelStoreFile {
    try {
      const text = readFileSync(this.filePath, 'utf8');
      return parseStore(JSON.parse(text) as unknown);
    } catch (error) {
      const code = typeof error === 'object' && error && 'code' in error ? (error as { code?: string }).code : undefined;
      if (code === 'ENOENT') return emptyStore();
      throw error;
    }
  }

  write(data: ChannelStoreFile): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.filePath);
  }
}
