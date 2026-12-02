import {
  AttachmentBuilder,
  type Client,
  type Message,
  type TextChannel,
  type Webhook,
  type WebhookMessageCreateOptions,
} from 'discord.js';

import { isRoutableGuildChannel, WEBHOOK_NAME } from './channels.js';
import { shouldWaitForEmbed } from './classify.js';
import { executeRoute, type SentHandle } from './execute.js';
import { expandDeliveries, type NamedFile, type OutboundPayload } from './format.js';
import { logger } from './logger.js';
import { planRoute, precheck, prefilter } from './plan.js';
import type { DestinationDirectory } from './provision.js';
import { toSnapshot } from './snapshot.js';
import type { AppConfig, MessageMeta } from './types.js';

const webhookCache = new Map<string, Webhook>();

type HookChannel = TextChannel & {
  fetchWebhooks: TextChannel['fetchWebhooks'];
  createWebhook: TextChannel['createWebhook'];
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isUnknownMessage(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 10008;
}

function snapshotFrom(message: Message) {
  return toSnapshot({
    content: message.content,
    attachments: message.attachments.values(),
    embeds: message.embeds,
  });
}

function metaFrom(message: Message): MessageMeta {
  const parentId = 'parentId' in message.channel && typeof message.channel.parentId === 'string' ? message.channel.parentId : null;
  return {
    authorIsBot: message.author.bot || Boolean(message.webhookId),
    webhookId: message.webhookId,
    system: message.system,
    guildId: message.guildId,
    channelId: message.channelId,
    parentId,
    channelKind: isRoutableGuildChannel(message.channel.type) ? 'guild-text' : 'other',
  };
}

function authorLabel(message: Message): string {
  return message.member?.displayName || message.author.displayName || message.author.username;
}

function authorAvatar(message: Message): string {
  return message.author.displayAvatarURL({ extension: 'png', size: 128 });
}

async function loadHookChannel(client: Client, channelId: string): Promise<HookChannel> {
  const channel = await client.channels.fetch(channelId);
  if (!channel || !isRoutableGuildChannel(channel.type) || !channel.isTextBased() || channel.isDMBased()) {
    throw new Error(`Destination ${channelId} is not a guild text or announcement channel`);
  }
  if (!('fetchWebhooks' in channel) || !('createWebhook' in channel)) {
    throw new Error(`Destination ${channelId} does not support webhooks`);
  }
  return channel as HookChannel;
}

async function getWebhook(channel: HookChannel): Promise<Webhook> {
  const cached = webhookCache.get(channel.id);
  if (cached) return cached;
  const hooks = await channel.fetchWebhooks();
  const existing = hooks.find(
    (hook) => hook.name === WEBHOOK_NAME && hook.owner?.id === channel.client.user?.id && Boolean(hook.token),
  );
  const webhook =
    existing ??
    (await channel.createWebhook({
      name: WEBHOOK_NAME,
      reason: 'Repost messages routed by content type',
    }));
  webhookCache.set(channel.id, webhook);
  return webhook;
}

function toFiles(files: readonly NamedFile[]): AttachmentBuilder[] | undefined {
  if (files.length === 0) return undefined;
  return files.map((file) => new AttachmentBuilder(file.url, { name: file.name }));
}

async function deliver(channel: HookChannel, payload: OutboundPayload): Promise<SentHandle> {
  const allowedMentions = { parse: ['users' as const] };
  try {
    const webhook = await getWebhook(channel);
    const options: WebhookMessageCreateOptions = {
      content: payload.content,
      username: payload.username,
      allowedMentions,
      ...(payload.avatarURL ? { avatarURL: payload.avatarURL } : {}),
      ...(payload.files.length > 0 ? { files: toFiles(payload.files) } : {}),
    };
    const sent = await webhook.send(options);
    return {
      id: sent.id,
      remove: async () => {
        await webhook.deleteMessage(sent.id);
      },
    };
  } catch (error) {
    webhookCache.delete(channel.id);
    logger.warn('webhook delivery failed; using an embed instead', {
      channelId: channel.id,
      err: error instanceof Error ? error.message : String(error),
    });
    const sent = await channel.send({
      embeds: [
        {
          color: payload.fallback.color,
          author: {
            name: payload.fallback.authorName,
            ...(payload.fallback.authorIconURL ? { icon_url: payload.fallback.authorIconURL } : {}),
          },
          description: payload.fallback.description,
          fields: [
            {
              name: '출처',
              value: `<#${payload.fallback.sourceChannelId}>\n${payload.fallback.jumpUrl}`,
            },
          ],
        },
      ],
      allowedMentions,
      ...(payload.files.length > 0 ? { files: toFiles(payload.files) } : {}),
    });
    return {
      id: sent.id,
      remove: async () => {
        await sent.delete();
      },
    };
  }
}

export async function routeMessage(message: Message, config: AppConfig, directory: DestinationDirectory): Promise<void> {
  let current = message;
  if (current.partial) {
    try {
      current = await current.fetch();
    } catch (error) {
      if (isUnknownMessage(error)) return;
      logger.warn('failed to fetch a partial message', {
        messageId: message.id,
        err: error instanceof Error ? error.message : String(error),
      });
      return;
    }
  }

  const meta = metaFrom(current);
  const screened = prefilter(meta, config);
  if (screened) {
    logger.debug('ignored message', {
      reason: screened,
      messageId: current.id,
      channelId: current.channelId,
    });
    return;
  }

  let routing = config;
  if (current.guildId) {
    try {
      const prepared = await directory.prepare(current.guildId);
      routing = { ...config, channels: prepared.channels, categoryIds: prepared.categoryIds };
    } catch (error) {
      logger.error('failed to prepare destination channels', {
        guildId: current.guildId,
        messageId: current.id,
        err: error instanceof Error ? error.message : String(error),
      });
      return;
    }
  }

  const blocked = precheck(meta, routing);
  if (blocked) {
    logger.debug('ignored message', {
      reason: blocked,
      messageId: current.id,
      channelId: current.channelId,
    });
    return;
  }

  let snapshot = snapshotFrom(current);
  if (shouldWaitForEmbed(snapshot, config.embedWaitMs)) {
    await delay(config.embedWaitMs);
    try {
      current = await current.fetch();
      snapshot = snapshotFrom(current);
    } catch (error) {
      if (isUnknownMessage(error)) return;
      logger.warn('refetch before classify failed', {
        messageId: message.id,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const freshMeta = metaFrom(current);
  const plan = planRoute(snapshot, freshMeta, routing);
  if (plan.ignoreReason === 'missing-destination') {
    logger.warn('left the message in place because a destination channel is not configured', {
      messageId: current.id,
      channelId: current.channelId,
      missing: plan.missing,
    });
    return;
  }
  if (plan.deliveries.length === 0) {
    logger.debug('nothing to route', {
      reason: plan.ignoreReason,
      messageId: current.id,
      channelId: current.channelId,
    });
    return;
  }

  const items = expandDeliveries({
    snapshot,
    plan,
    authorName: authorLabel(current),
    avatarURL: authorAvatar(current),
    guildId: current.guildId ?? '',
    sourceChannelId: current.channelId,
  });

  try {
    const status = await executeRoute({
      items,
      deleteOriginal: plan.deleteOriginal,
      client: {
        send: async (item) => {
          const channel = await loadHookChannel(current.client, item.channelId);
          return deliver(channel, item.payload);
        },
        deleteOriginal: async () => {
          await current.delete();
        },
      },
    });
    logger.info('routed message', {
      messageId: current.id,
      authorId: current.author.id,
      sourceChannelId: current.channelId,
      status,
      deliveries: plan.deliveries.map((delivery) => ({
        type: delivery.type,
        channelId: delivery.channelId,
        attachments: delivery.attachmentIndexes.length,
      })),
    });
  } catch (error) {
    logger.error('routing failed; the original message was left in place', {
      messageId: current.id,
      channelId: current.channelId,
      err: error instanceof Error ? error.message : String(error),
    });
  }
}
