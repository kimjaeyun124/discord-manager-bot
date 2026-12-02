import { classifyMessage } from './classify.js';
import {
  ROUTE_PRIORITY,
  type AppConfig,
  type ChannelMap,
  type ContentType,
  type Delivery,
  type IgnoreReason,
  type MessageMeta,
  type MessageSnapshot,
  type RoutePlan,
} from './types.js';

export function configuredDestinationIds(channels: ChannelMap): Set<string> {
  const ids = new Set<string>();
  for (const id of Object.values(channels)) {
    if (id) ids.add(id);
  }
  return ids;
}

/** Filters that do not need the guild's created channels. */
export function prefilter(meta: MessageMeta, config: AppConfig): IgnoreReason | null {
  if (meta.authorIsBot || meta.webhookId) return 'bot';
  if (meta.system) return 'system';
  if (!meta.guildId) return 'guild';
  if (config.guildIds.length > 0 && !config.guildIds.includes(meta.guildId)) return 'guild';
  if (meta.channelKind !== 'guild-text') return 'unsupported-channel';
  if (config.sourceChannelIds.length > 0 && !config.sourceChannelIds.includes(meta.channelId)) {
    return 'not-source';
  }
  return null;
}

export function precheck(meta: MessageMeta, config: AppConfig): IgnoreReason | null {
  const early = prefilter(meta, config);
  if (early) return early;
  if (configuredDestinationIds(config.channels).has(meta.channelId)) return 'destination';
  if (
    config.sourceChannelIds.length === 0 &&
    meta.parentId &&
    config.categoryIds.includes(meta.parentId)
  ) {
    return 'destination';
  }
  return null;
}

function mustRoute(type: ContentType, config: AppConfig): boolean {
  if (type === 'text') return config.routePlainText;
  return true;
}

function ignored(reason: IgnoreReason, missing?: ContentType[]): RoutePlan {
  const plan: RoutePlan = { deliveries: [], deleteOriginal: false, ignoreReason: reason };
  if (missing && missing.length > 0) plan.missing = missing;
  return plan;
}

/**
 * Route every required part, or route nothing.
 * Plain text is required only when routePlainText is enabled.
 * A missing destination blocks the whole message so files are neither duplicated nor dropped.
 * The original is deleted only when every required part has a destination and deleteOriginal is set.
 * The caller still deletes only after every send succeeds.
 */
export function planRoute(snapshot: MessageSnapshot, meta: MessageMeta, config: AppConfig): RoutePlan {
  const reason = precheck(meta, config);
  if (reason) return ignored(reason);

  const parts = classifyMessage(snapshot);
  const missing: ContentType[] = [];
  const deliveries: Delivery[] = [];

  for (const part of parts) {
    if (!mustRoute(part.type, config)) continue;
    const channelId = config.channels[part.type];
    if (!channelId) {
      missing.push(part.type);
      continue;
    }
    deliveries.push({
      type: part.type,
      channelId,
      attachmentIndexes: part.attachmentIndexes,
      includeContent: false,
    });
  }

  if (missing.length > 0) return ignored('missing-destination', missing);
  if (deliveries.length === 0) return ignored('nothing-to-route');

  const primary = ROUTE_PRIORITY.find((type) => deliveries.some((delivery) => delivery.type === type));
  for (const delivery of deliveries) {
    delivery.includeContent = delivery.type === primary;
  }

  return {
    deliveries,
    deleteOriginal: config.deleteOriginal,
  };
}
