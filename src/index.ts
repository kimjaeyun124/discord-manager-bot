import { Client, GatewayIntentBits, type Channel, type ClientEvents } from 'discord.js';
import dotenv from 'dotenv';

import { isRoutableGuildChannel } from './channels.js';
import { loadConfig } from './config.js';
import { logger, setLogLevel } from './logger.js';
import { routeMessage } from './router.js';
import { CONTENT_TYPES, type AppConfig } from './types.js';

dotenv.config({ override: false });

const { config, warnings } = loadConfig();
setLogLevel(config.logLevel);
for (const warning of warnings) logger.warn(warning);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function logDestinations(readyClient: Client<true>, appConfig: AppConfig): Promise<void> {
  const guild = await readyClient.guilds.fetch(appConfig.guildId).catch(() => null);
  if (!guild) {
    logger.error('the bot cannot see the configured guild', { guildId: appConfig.guildId });
  } else {
    logger.info('connected', { user: readyClient.user.tag, guild: guild.name, guildId: guild.id });
  }

  for (const type of CONTENT_TYPES) {
    const channelId = appConfig.channels[type];
    if (!channelId) continue;
    const channel = await readyClient.channels.fetch(channelId).catch(() => null);
    if (!channel || !isDestination(channel)) {
      logger.error('destination channel is missing or is not a text channel', { type, channelId });
      continue;
    }
    if (channel.guildId !== appConfig.guildId) {
      logger.error('destination channel belongs to a different guild', { type, channelId });
      continue;
    }
    logger.info('destination ready', { type, channelId });
  }
}

function isDestination(channel: Channel): channel is Channel & { guildId: string } {
  return isRoutableGuildChannel(channel.type) && 'guildId' in channel && typeof channel.guildId === 'string';
}

const onReady: (...args: ClientEvents['clientReady']) => void = (readyClient) => {
  void logDestinations(readyClient, config);
};

client.once('clientReady', onReady);

client.on('messageCreate', (message) => {
  void routeMessage(message, config);
});

client.on('error', (error) => {
  logger.error('discord client error', { err: error.message });
});

client.on('shardDisconnect', (event, shardId) => {
  logger.warn('shard disconnected', { shardId, code: event.code });
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutting down', { signal });
  try {
    await Promise.race([client.destroy(), delay(10_000)]);
  } catch (error) {
    logger.error('shutdown failed', { err: error instanceof Error ? error.message : String(error) });
  }
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('unhandledRejection', (reason) => {
  logger.error('unhandled rejection', { err: reason instanceof Error ? reason.message : String(reason) });
});
process.on('uncaughtException', (error) => {
  logger.error('uncaught exception', { err: error.message });
  process.exit(1);
});

try {
  await client.login(config.token);
} catch (error) {
  logger.error('login failed', { err: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}
