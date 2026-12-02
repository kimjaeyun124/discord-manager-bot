import { readFileSync } from 'node:fs';
import path from 'node:path';

import { configuredDestinationIds } from './plan.js';
import { CONTENT_TYPES, type AppConfig, type ChannelMap, type ContentType, type LogLevel } from './types.js';

export interface FileConfig {
  guildId?: string;
  guildIds?: string[];
  sourceChannels?: string[];
  deleteOriginal?: boolean;
  routePlainText?: boolean;
  embedWaitMs?: number;
  logLevel?: LogLevel;
  dataDir?: string;
  channels?: ChannelMap;
}

const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];
const SNOWFLAKE = /^\d{17,20}$/;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function isContentType(value: string): value is ContentType {
  return (CONTENT_TYPES as readonly string[]).includes(value);
}

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

export function parseConfigFile(raw: unknown): FileConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('Config file must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const file: FileConfig = {};

  if ('guildId' in obj && obj.guildId !== undefined) {
    if (typeof obj.guildId !== 'string') throw new ConfigError('guildId must be a string');
    file.guildId = obj.guildId;
  }
  if ('guildIds' in obj && obj.guildIds !== undefined) {
    if (!Array.isArray(obj.guildIds) || obj.guildIds.some((entry) => typeof entry !== 'string')) {
      throw new ConfigError('guildIds must be an array of strings');
    }
    file.guildIds = obj.guildIds;
  }
  if ('dataDir' in obj && obj.dataDir !== undefined) {
    if (typeof obj.dataDir !== 'string') throw new ConfigError('dataDir must be a string');
    file.dataDir = obj.dataDir;
  }
  if ('sourceChannels' in obj && obj.sourceChannels !== undefined) {
    if (!Array.isArray(obj.sourceChannels) || obj.sourceChannels.some((entry) => typeof entry !== 'string')) {
      throw new ConfigError('sourceChannels must be an array of strings');
    }
    file.sourceChannels = obj.sourceChannels;
  }
  if ('deleteOriginal' in obj && obj.deleteOriginal !== undefined) {
    if (typeof obj.deleteOriginal !== 'boolean') throw new ConfigError('deleteOriginal must be a boolean');
    file.deleteOriginal = obj.deleteOriginal;
  }
  if ('routePlainText' in obj && obj.routePlainText !== undefined) {
    if (typeof obj.routePlainText !== 'boolean') throw new ConfigError('routePlainText must be a boolean');
    file.routePlainText = obj.routePlainText;
  }
  if ('embedWaitMs' in obj && obj.embedWaitMs !== undefined) {
    if (typeof obj.embedWaitMs !== 'number' || !Number.isInteger(obj.embedWaitMs)) {
      throw new ConfigError('embedWaitMs must be an integer');
    }
    file.embedWaitMs = obj.embedWaitMs;
  }
  if ('logLevel' in obj && obj.logLevel !== undefined) {
    if (typeof obj.logLevel !== 'string' || !isLogLevel(obj.logLevel)) {
      throw new ConfigError('logLevel must be debug, info, warn, or error');
    }
    file.logLevel = obj.logLevel;
  }
  if ('channels' in obj && obj.channels !== undefined) {
    if (obj.channels === null || typeof obj.channels !== 'object' || Array.isArray(obj.channels)) {
      throw new ConfigError('channels must be an object');
    }
    const channels: ChannelMap = {};
    for (const [key, value] of Object.entries(obj.channels)) {
      if (!isContentType(key)) throw new ConfigError(`Unknown channel type: ${key}`);
      if (typeof value !== 'string') throw new ConfigError(`channels.${key} must be a string`);
      channels[key] = value;
    }
    file.channels = channels;
  }

  return file;
}

function parseBool(value: string, label: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false;
  throw new ConfigError(`${label} must be a boolean`);
}

function parseSnowflake(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SNOWFLAKE.test(trimmed)) throw new ConfigError(`${label} must be a Discord snowflake`);
  return trimmed;
}

function optionalSnowflake(value: string | undefined, label: string): string | undefined {
  if (!value?.trim()) return undefined;
  return parseSnowflake(value, label);
}

function envBool(env: Record<string, string | undefined>, key: string): boolean | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  return parseBool(raw, key);
}

function snowflakeList(value: string, label: string): string[] {
  return [...new Set(value.split(/[\s,]+/).filter(Boolean).map((id) => parseSnowflake(id, label)))];
}

export function resolveConfig(env: Record<string, string | undefined>, file?: FileConfig): AppConfig {
  const token = env.DISCORD_TOKEN?.trim() ?? '';
  if (!token) throw new ConfigError('DISCORD_TOKEN is required');

  let guildIds: string[] = [];
  const guildEnv = env.DISCORD_GUILD_ID?.trim();
  if (guildEnv) {
    guildIds = snowflakeList(guildEnv, 'DISCORD_GUILD_ID');
  } else if (file?.guildIds?.some((id) => id.trim())) {
    guildIds = file.guildIds.map((id) => id.trim()).filter(Boolean).map((id) => parseSnowflake(id, 'guildIds'));
  } else if (file?.guildId?.trim()) {
    guildIds = [parseSnowflake(file.guildId, 'guildId')];
  }
  guildIds = [...new Set(guildIds)];

  const channelOverrides: ChannelMap = {};
  for (const type of CONTENT_TYPES) {
    const envKey = `CHANNEL_${type.toUpperCase()}`;
    const raw = env[envKey]?.trim() || file?.channels?.[type]?.trim() || '';
    const id = optionalSnowflake(raw, envKey);
    if (id) channelOverrides[type] = id;
  }

  let sourceChannelIds: string[] = [];
  const sourceEnv = env.SOURCE_CHANNELS?.trim();
  if (sourceEnv) {
    sourceChannelIds = sourceEnv
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((id) => parseSnowflake(id, 'SOURCE_CHANNELS'));
  } else if (file?.sourceChannels) {
    sourceChannelIds = file.sourceChannels
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => parseSnowflake(id, 'sourceChannels'));
  }
  sourceChannelIds = [...new Set(sourceChannelIds)];

  const deleteOriginal = envBool(env, 'DELETE_ORIGINAL') ?? file?.deleteOriginal ?? true;
  const routePlainText = envBool(env, 'ROUTE_PLAIN_TEXT') ?? file?.routePlainText ?? false;

  let embedWaitMs = file?.embedWaitMs ?? 1500;
  const waitRaw = env.EMBED_WAIT_MS;
  if (waitRaw !== undefined && waitRaw.trim() !== '') {
    if (!/^\d+$/.test(waitRaw.trim())) throw new ConfigError('EMBED_WAIT_MS must be an integer');
    embedWaitMs = Number(waitRaw.trim());
  }
  if (!Number.isInteger(embedWaitMs) || embedWaitMs < 0 || embedWaitMs > 10_000) {
    throw new ConfigError('EMBED_WAIT_MS must be between 0 and 10000');
  }

  let logLevel: LogLevel = file?.logLevel ?? 'info';
  const levelRaw = env.LOG_LEVEL?.trim();
  if (levelRaw) {
    const normalized = levelRaw.toLowerCase();
    if (!isLogLevel(normalized)) throw new ConfigError('LOG_LEVEL must be debug, info, warn, or error');
    logLevel = normalized;
  }

  const dataDir = env.DATA_DIR?.trim() || file?.dataDir?.trim() || path.join(process.cwd(), 'data');

  return {
    token,
    guildIds,
    sourceChannelIds,
    deleteOriginal,
    routePlainText,
    embedWaitMs,
    logLevel,
    channelOverrides,
    channels: { ...channelOverrides },
    categoryIds: [],
    dataDir,
  };
}

export function configWarnings(config: AppConfig, fileRaw?: unknown): string[] {
  const warnings: string[] = [];
  const destinations = configuredDestinationIds(config.channelOverrides);
  for (const id of config.sourceChannelIds) {
    if (destinations.has(id)) {
      warnings.push(`Source channel ${id} is also a destination, so messages there are ignored`);
    }
  }
  if (fileRaw && typeof fileRaw === 'object' && !Array.isArray(fileRaw)) {
    const obj = fileRaw as Record<string, unknown>;
    if ('token' in obj || 'discordToken' in obj || 'DISCORD_TOKEN' in obj) {
      warnings.push('A token in the config file is ignored. Set DISCORD_TOKEN in the environment');
    }
  }
  return warnings;
}

export function loadConfigFrom(env: Record<string, string | undefined>): { config: AppConfig; warnings: string[] } {
  let file: FileConfig | undefined;
  let raw: unknown;
  const configPath = env.CONFIG_PATH?.trim();
  if (configPath) {
    let text: string;
    try {
      text = readFileSync(configPath, 'utf8');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ConfigError(`Cannot read config file ${configPath}: ${detail}`);
    }
    try {
      raw = JSON.parse(text) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ConfigError(`Config file ${configPath} is not valid JSON: ${detail}`);
    }
    file = parseConfigFile(raw);
  }

  const config = resolveConfig(env, file);
  return { config, warnings: configWarnings(config, raw) };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): { config: AppConfig; warnings: string[] } {
  return loadConfigFrom(env);
}
