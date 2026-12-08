import {
  AttachmentBuilder,
  type Client,
  type Message,
  type TextChannel,
  type Webhook,
  type WebhookMessageCreateOptions,
} from 'discord.js';

import { isRoutableGuildChannel, WEBHOOK_NAME } from './channels.js';
import type { ChannelSendQueue } from './channel-queue.js';
import { shouldWaitForEmbed } from './classify.js';
import type { DriveBackupScheduler } from './drive-backup.js';
import { shouldDeleteOriginal, uploadLimitBytes } from './limits.js';
import { executeRoute, type SentAttachment, type SentHandle } from './execute.js';
import { expandDeliveries, messageJumpUrl, placeDriveNote, type NamedFile, type OutboundPayload } from './format.js';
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

function copiedFiles(attachments: Iterable<{ url: string; contentType?: string | null; size?: number | null }>): SentAttachment[] {
  const files: SentAttachment[] = [];
  for (const attachment of attachments) {
    if (!attachment.url) continue;
    files.push({
      url: attachment.url,
      contentType: attachment.contentType ?? null,
      ...(typeof attachment.size === 'number' ? { size: attachment.size } : {}),
    });
  }
  return files;
}

async function sendFollowUp(input: {
  webhook: Webhook | null;
  channel: HookChannel;
  payload: OutboundPayload;
  content: string;
}): Promise<void> {
  const allowedMentions = { parse: [] as Array<'users'> };
  if (input.webhook) {
    await input.webhook.send({
      content: input.content,
      username: input.payload.username,
      allowedMentions,
      ...(input.payload.avatarURL ? { avatarURL: input.payload.avatarURL } : {}),
    });
    return;
  }
  await input.channel.send({ content: input.content, allowedMentions });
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
      files: copiedFiles(sent.attachments.values()),
      remove: async () => {
        await webhook.deleteMessage(sent.id);
      },
      appendDriveNote: async (note: string) => {
        const placed = placeDriveNote({ content: payload.content, note, canEdit: true });
        if (placed.mode === 'edit') {
          try {
            await webhook.editMessage(sent.id, { content: placed.content });
            payload.content = placed.content;
            return;
          } catch (editError) {
            logger.warn('could not edit the repost with drive links; sending a follow-up', {
              channelId: channel.id,
              err: editError instanceof Error ? editError.message : String(editError),
            });
          }
        }
        const followUp = placeDriveNote({ content: '', note, canEdit: false }).content;
        if (!followUp) return;
        await sendFollowUp({ webhook, channel, payload, content: followUp });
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
      files: copiedFiles(sent.attachments.values()),
      remove: async () => {
        await sent.delete();
      },
      appendDriveNote: async (note: string) => {
        const placed = placeDriveNote({ content: '', note, canEdit: false });
        if (!placed.content) return;
        await sendFollowUp({ webhook: null, channel, payload, content: placed.content });
      },
    };
  }
}

export type RouteResult = 'unread' | 'retry' | 'ignored' | 'routed' | 'failed';

/** Advance the backfill cursor after a decision. Unread and retry stay put so the next startup can try again. */
export function shouldAdvanceCursor(result: RouteResult): boolean {
  return result === 'ignored' || result === 'routed' || result === 'failed';
}

function sourceChannelName(message: Message): string | undefined {
  if ('name' in message.channel && typeof message.channel.name === 'string' && message.channel.name.trim()) {
    return message.channel.name.trim();
  }
  return undefined;
}

export async function routeMessage(
  message: Message,
  config: AppConfig,
  directory: DestinationDirectory,
  drive: DriveBackupScheduler | null = null,
  sends?: ChannelSendQueue,
): Promise<RouteResult> {
  let current = message;
  if (current.partial) {
    try {
      current = await current.fetch();
    } catch (error) {
      if (isUnknownMessage(error)) return 'unread';
      logger.warn('failed to fetch a partial message', {
        messageId: message.id,
        err: error instanceof Error ? error.message : String(error),
      });
      return 'unread';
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
    return 'ignored';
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
      return 'retry';
    }
  }

  const blocked = precheck(meta, routing);
  if (blocked) {
    logger.debug('ignored message', {
      reason: blocked,
      messageId: current.id,
      channelId: current.channelId,
    });
    return 'ignored';
  }

  let snapshot = snapshotFrom(current);
  if (shouldWaitForEmbed(snapshot, config.embedWaitMs)) {
    await delay(config.embedWaitMs);
    try {
      current = await current.fetch();
      snapshot = snapshotFrom(current);
    } catch (error) {
      if (isUnknownMessage(error)) return 'unread';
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
    return 'ignored';
  }
  if (plan.deliveries.length === 0) {
    logger.debug('nothing to route', {
      reason: plan.ignoreReason,
      messageId: current.id,
      channelId: current.channelId,
    });
    return 'ignored';
  }

  const uploadLimit = uploadLimitBytes(current.guild?.premiumTier);
  const items = expandDeliveries({
    snapshot,
    plan,
    authorName: authorLabel(current),
    avatarURL: authorAvatar(current),
    guildId: current.guildId ?? '',
    sourceChannelId: current.channelId,
    uploadLimitBytes: uploadLimit,
  });
  const oversized = items.some((item) => item.sources?.some((source) => source.oversized));

  // Captured only after each send succeeds. Used once routing finishes, so a Drive
  // failure cannot roll back the reposts or skip deleting the original.
  const posted: Array<{ item: (typeof items)[number]; handle: SentHandle }> = [];
  try {
    const status = await executeRoute({
      items,
      deleteOriginal: shouldDeleteOriginal(plan.deleteOriginal, oversized),
      client: {
        send: async (item) => {
          const run = async () => {
            const channel = await loadHookChannel(current.client, item.channelId);
            const handle = await deliver(channel, item.payload);
            posted.push({ item, handle });
            return handle;
          };
          // Queue per destination so a burst stays ordered and spaced on that channel.
          return sends ? sends.run(item.channelId, run) : run();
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
    return 'failed';
  }

  if (!drive || !config.drive.enabled) return 'routed';
  const targets = posted.flatMap(({ item, handle }) => {
    if (!handle.appendDriveNote || !item.sources || item.sources.length === 0) return [];
    return [
      {
        sources: item.sources,
        reposted: handle.files ?? [],
        appendNote: handle.appendDriveNote,
      },
    ];
  });
  if (targets.length === 0) return 'routed';
  void drive
    .schedule(targets, {
      authorName: authorLabel(current),
      sourceChannelId: current.channelId,
      sourceChannelName: sourceChannelName(current),
      jumpUrl: messageJumpUrl(current.guildId ?? '', current.channelId, current.id),
      messageId: current.id,
      createdAt: current.createdAt,
      uploadTypes: config.drive.uploadTypes,
    })
    .catch((error: unknown) => {
      logger.warn('drive backup failed', {
        messageId: current.id,
        err: error instanceof Error ? error.message : String(error),
      });
    });
  return 'routed';
}
