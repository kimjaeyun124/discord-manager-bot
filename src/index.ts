import path from 'node:path';

import { Client, GatewayIntentBits, type Message } from 'discord.js';
import dotenv from 'dotenv';

import { ArrivalBuffer, HandledMessages, collectBackfillIds, isBackfillSource } from './backfill.js';
import { isRoutableGuildChannel } from './channels.js';
import { ChannelSendQueue, OrderedTasks } from './channel-queue.js';
import { loadConfig } from './config.js';
import { JsonCursorStore } from './cursors.js';
import { createDriveBackup } from './drive-backup.js';
import { GoogleDriveClient } from './drive.js';
import { HealthHeartbeat, heartbeatPath } from './health.js';
import { logger, publicError, setErrorNotifier, setLogLevel } from './logger.js';
import { createErrorNotifier } from './notify.js';
import { createDestinationDirectory } from './provision.js';
import { routeMessage, shouldAdvanceCursor } from './router.js';
import { JsonChannelStore } from './store.js';

dotenv.config({ override: false });

const { config, warnings } = loadConfig();
setLogLevel(config.logLevel);
for (const warning of warnings) logger.warn(warning);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const store = new JsonChannelStore(path.join(config.dataDir, 'channels.json'));
const cursors = new JsonCursorStore(path.join(config.dataDir, 'cursors.json'));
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

const sends = new ChannelSendQueue({
  intervalMs: 1_100,
  maxRateRetries: 3,
  sleep: delay,
});
const routes = new OrderedTasks();
const handled = new HandledMessages();
const arrivals = new ArrivalBuffer<Message>();
const health = new HealthHeartbeat(heartbeatPath(config.dataDir));

if (config.logChannelId) {
  setErrorNotifier(
    createErrorNotifier({
      channelId: config.logChannelId,
      send: (channelId, content) =>
        sends.run(channelId, async () => {
          const channel = await client.channels.fetch(channelId);
          if (!channel || !channel.isTextBased() || channel.isDMBased()) {
            throw new Error(`Log channel ${channelId} is not a guild text channel`);
          }
          await channel.send({ content, allowedMentions: { parse: [] } });
        }),
      onSendError: (error) => {
        logger.warn('failed to notify the log channel', { err: publicError(error) });
      },
    }),
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function handleMessage(message: Message): Promise<void> {
  if (!handled.claim(message.id)) return;
  try {
    const result = await routeMessage(message, config, directory, driveBackup, sends);
    if (shouldAdvanceCursor(result)) cursors.advance(message.channelId, message.id);
  } catch (error) {
    logger.error('routing failed', {
      messageId: message.id,
      channelId: message.channelId,
      err: error instanceof Error ? error.message : String(error),
    });
  } finally {
    handled.finish(message.id);
  }
}

function enqueueLive(message: Message): void {
  void routes.submit(() => handleMessage(message));
}

async function backfillChannel(channel: {
  id: string;
  messages: {
    fetch(options: { limit: number; after?: string }): Promise<{ values(): Iterable<Message> }>;
  };
}): Promise<void> {
  const byId = new Map<string, Message>();
  const ids = await collectBackfillIds({
    cursor: cursors.get(channel.id),
    limit: config.backfillLimit,
    fetchPage: async (after, pageSize) => {
      const page = await channel.messages.fetch(after ? { limit: pageSize, after } : { limit: pageSize });
      const messages = [...page.values()];
      for (const message of messages) byId.set(message.id, message);
      return messages.map((message) => message.id);
    },
  });
  for (const id of ids) {
    const message = byId.get(id);
    if (!message) continue;
    await routes.submit(() => handleMessage(message));
  }
  if (ids.length > 0) logger.info('backfill scanned', { channelId: channel.id, messages: ids.length });
}

async function backfillJoined(readyClient: Client<true>): Promise<void> {
  if (config.backfillLimit <= 0) return;
  const guilds = await readyClient.guilds.fetch();
  for (const [guildId] of guilds) {
    if (config.guildIds.length > 0 && !config.guildIds.includes(guildId)) continue;
    let prepared;
    try {
      prepared = await directory.prepare(guildId);
    } catch (error) {
      logger.error('failed to prepare guild before backfill', {
        guildId,
        err: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const guild = await readyClient.guilds.fetch(guildId);
    const channels = await guild.channels.fetch();
    const destinationIds = Object.values(prepared.channels).filter((id): id is string => Boolean(id));
    for (const channel of channels.values()) {
      if (!channel || !isRoutableGuildChannel(channel.type) || !channel.isTextBased() || channel.isThread()) continue;
      const source = isBackfillSource(
        { id: channel.id, parentId: channel.parentId, routable: true },
        {
          guildAllowed: true,
          sourceChannelIds: config.sourceChannelIds,
          destinationIds,
          categoryIds: prepared.categoryIds,
        },
      );
      if (!source) continue;
      try {
        await backfillChannel(channel);
      } catch (error) {
        logger.error('backfill failed', {
          guildId,
          channelId: channel.id,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

let backfillDepth = 0;
let backfillChain: Promise<void> = Promise.resolve();

function scheduleBackfill(readyClient: Client<true>): void {
  backfillDepth += 1;
  arrivals.pause();
  const finish = () => {
    backfillDepth -= 1;
    if (backfillDepth === 0) {
      for (const message of arrivals.drain()) enqueueLive(message);
    }
  };
  backfillChain = backfillChain
    .catch(() => undefined)
    .then(async () => {
      try {
        await backfillJoined(readyClient);
      } catch (error) {
        logger.error('backfill failed', { err: error instanceof Error ? error.message : String(error) });
      } finally {
        finish();
      }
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
  health.start(() => readyClient.isReady());
  void prepareJoinedGuilds(readyClient).finally(() => {
    scheduleBackfill(readyClient);
  });
});

client.on('guildCreate', (guild) => {
  void directory.prepare(guild.id).then(
    (prepared) => {
      logger.info('joined guild', { guildId: guild.id, channels: prepared.channels });
      if (client.isReady()) scheduleBackfill(client);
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
  arrivals.push(message, enqueueLive);
});

client.on('error', (error) => {
  logger.error('discord client error', { err: error.message });
});

client.on('shardDisconnect', (event, shardId) => {
  health.markDown();
  logger.warn('shard disconnected', { shardId, code: event.code });
});

client.on('shardResume', (_id, replayed) => {
  if (!client.isReady()) return;
  health.markReady();
  logger.info('shard resumed', { replayed });
  scheduleBackfill(client);
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutting down', { signal });
  health.stop();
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
