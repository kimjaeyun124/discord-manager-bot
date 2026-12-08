import path from 'node:path';

import { Client, GatewayIntentBits } from 'discord.js';
import dotenv from 'dotenv';

import { loadConfig } from './config.js';
import { createDriveBackup } from './drive-backup.js';
import { GoogleDriveClient } from './drive.js';
import { logger, setLogLevel } from './logger.js';
import { createDestinationDirectory } from './provision.js';
import { routeMessage } from './router.js';
import { JsonChannelStore } from './store.js';

dotenv.config({ override: false });

const { config, warnings } = loadConfig();
setLogLevel(config.logLevel);
for (const warning of warnings) logger.warn(warning);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const store = new JsonChannelStore(path.join(config.dataDir, 'channels.json'));
const directory = createDestinationDirectory(client, config, store);
const driveBackup = config.drive.enabled
  ? createDriveBackup({
      client: new GoogleDriveClient({
        clientId: config.drive.clientId,
        clientSecret: config.drive.clientSecret,
        refreshToken: config.drive.refreshToken,
        folderId: config.drive.folderId,
      }),
    })
  : null;
if (driveBackup) {
  logger.info('google drive backup enabled', {
    uploadTypes: config.drive.uploadTypes,
    folderConfigured: Boolean(config.drive.folderId),
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function prepareJoinedGuilds(readyClient: Client<true>): Promise<void> {
  logger.info('connected', { user: readyClient.user.tag });
  const guilds = await readyClient.guilds.fetch();
  for (const [guildId] of guilds) {
    try {
      const prepared = await directory.prepare(guildId);
      logger.info('guild ready', {
        guildId,
        categoryIds: prepared.categoryIds,
        channels: prepared.channels,
      });
    } catch (error) {
      logger.error('failed to prepare guild', {
        guildId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

client.once('clientReady', (readyClient) => {
  void prepareJoinedGuilds(readyClient);
});

client.on('guildCreate', (guild) => {
  void directory.prepare(guild.id).then(
    (prepared) => {
      logger.info('joined guild', { guildId: guild.id, channels: prepared.channels });
    },
    (error: unknown) => {
      logger.error('failed to prepare a new guild', {
        guildId: guild.id,
        err: error instanceof Error ? error.message : String(error),
      });
    },
  );
});

client.on('messageCreate', (message) => {
  void routeMessage(message, config, directory, driveBackup);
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
